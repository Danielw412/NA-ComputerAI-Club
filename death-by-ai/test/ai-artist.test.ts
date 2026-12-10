import { test } from 'node:test'
import assert from 'node:assert/strict'
import type Anthropic from '@anthropic-ai/sdk'
import { artistConfig, drawDeath } from '../worker/ai/artist.ts'
import type { ArtInput, DrawOptions, LookResult } from '../worker/ai/artist.ts'
import { ART_FRAGMENT_LIMIT, ART_MAX_LOOKS, ART_MAX_STEPS, layersAt } from '../shared/art.ts'
import type { ArtStep } from '../shared/protocol.ts'

const INPUT: ArtInput = { scenario: 'A volcano erupts', playerName: 'Sam', plan: 'Surf the lava', story: 'Sam surfs the lava. Sam does not survive.' }
const RECT = '<rect x="0" y="0" width="10" height="10" fill="#000"/>'
const PNG: LookResult = { ok: true, image: { type: 'image/png', data: 'AAAA' } }

type Block = { text: string } | { tool: string; input?: Record<string, unknown> }
let counter = 0
function reply(...blocks: Block[]): Anthropic.Message {
  const content = blocks.map((b) =>
    'text' in b ? { type: 'text', text: b.text } : { type: 'tool_use', id: `tu_${++counter}`, name: b.tool, input: b.input ?? {} },
  )
  return { id: 'm', type: 'message', role: 'assistant', model: 'x', content, stop_reason: 'tool_use', stop_sequence: null, usage: {} } as unknown as Anthropic.Message
}

interface Harness {
  opts: DrawOptions
  steps: ArtStep[]
  calls: Anthropic.MessageCreateParamsNonStreaming[]
  svgs: string[]
}

function setup(script: (Anthropic.Message | Error)[] | ((n: number) => Anthropic.Message), over: Partial<DrawOptions> = {}): Harness {
  const steps: ArtStep[] = []
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = []
  const svgs: string[] = []
  const opts: DrawOptions = {
    apiKey: 'sk-secret-key-123',
    baseUrl: 'https://example.invalid',
    mock: false,
    model: 'claude-sonnet-5-5',
    input: INPUT,
    look: async (svg) => {
      svgs.push(svg)
      return PNG
    },
    onStep: (s) => steps.push(s),
    signal: new AbortController().signal,
    createMessage: async (params) => {
      // Snapshot: the loop keeps appending to the same messages array.
      calls.push({ ...params, messages: structuredClone(params.messages) })
      if (typeof script === 'function') return script(calls.length)
      const next = script[calls.length - 1]
      if (!next) throw new Error('script ran out')
      if (next instanceof Error) throw next
      return next
    },
    ...over,
  }
  return { opts, steps, calls, svgs }
}

const add = (layer: string, svg = RECT): Block => ({ tool: 'add_shape', input: { layer, svg } })

test('config: key precedence and mock flag', () => {
  assert.deepEqual(artistConfig({}), { apiKey: undefined, baseUrl: 'https://api.anthropic.com', mock: true })
  assert.equal(artistConfig({ ART_API_KEY: 'a', NARRATOR_PROVIDER: 'anthropic', NARRATOR_API_KEY: 'n' }).apiKey, 'a')
  assert.equal(artistConfig({ NARRATOR_PROVIDER: 'anthropic', NARRATOR_API_KEY: 'n', JUDGE_PROVIDER: 'anthropic', JUDGE_API_KEY: 'j' }).apiKey, 'n')
  assert.equal(artistConfig({ NARRATOR_PROVIDER: 'openai', NARRATOR_API_KEY: 'n', JUDGE_PROVIDER: 'anthropic', JUDGE_API_KEY: 'j' }).apiKey, 'j')
  assert.equal(artistConfig({ NARRATOR_API_KEY: 'n', JUDGE_API_KEY: 'j' }).mock, true)
  const c = artistConfig({ ART_API_KEY: 'a', ART_BASE_URL: 'https://proxy.test' })
  assert.deepEqual(c, { apiKey: 'a', baseUrl: 'https://proxy.test', mock: false })
})

test('loop: steps, notes, canvas replay and tool_results', async () => {
  const h = setup([
    reply({ text: '  Painting the\n sky.  ' }, add('sky')),
    reply(add('hazard')),
    reply({ text: 'Peeking.' }, { tool: 'look' }),
    reply({ text: 'x'.repeat(300) }, { tool: 'finish', input: { title: 'Lava Surfing Fail' } }),
  ])
  const out = await drawDeath(h.opts)
  assert.equal(out.title, 'Lava Surfing Fail')
  assert.deepEqual(out.steps, h.steps)
  assert.deepEqual(out.steps.map((s) => s.n), [1, 2, 3, 4])
  assert.deepEqual(out.steps.map((s) => s.tool), ['add_shape', 'add_shape', 'look', 'finish'])
  assert.equal(out.steps[0].note, 'Painting the sky.')
  assert.equal(out.steps[1].note, '')
  assert.equal(out.steps[0].result, 'Added layer sky (1 layers)'.replace('1 layers', '1 layer'))
  assert.equal(out.steps[1].result, 'Added layer hazard (2 layers)')
  assert.equal(out.steps[2].result, 'Looked at the canvas (1 of 3)')
  assert.ok(out.steps[3].note.length <= 140)
  assert.deepEqual(layersAt(out.steps).map((l) => l.id), ['sky', 'hazard'])
  assert.equal(h.svgs.length, 1)
  assert.ok(h.svgs[0].includes('id="hazard"'))

  // The look result goes back as an image block.
  const lookResult = h.calls[3].messages.at(-1)!.content as Anthropic.ToolResultBlockParam[]
  const content = lookResult[0].content as Anthropic.ContentBlockParam[]
  assert.equal(content[0].type, 'image')
  // Untrusted text is wrapped in tags and tools are offered.
  assert.match(String(h.calls[0].messages[0].content), /<story>Sam surfs the lava/)
  assert.deepEqual(h.calls[0].tools!.map((t) => ('name' in t ? t.name : '')), ['add_shape', 'update_shape', 'remove_shape', 'look', 'finish'])
})

test('loop: rejected fragments become error steps and leave the canvas alone', async () => {
  const h = setup([
    reply(add('sky')),
    reply(add('sky')), // duplicate
    reply(add('Bad Id')),
    reply(add('empty', '<script>alert(1)</script>')),
    reply({ tool: 'update_shape', input: { layer: 'ghost', svg: RECT } }),
    reply(add('huge', `<rect width="1" height="1" fill="${'a'.repeat(ART_FRAGMENT_LIMIT)}"/>`)),
    reply({ tool: 'remove_shape', input: { layer: 'nope' } }),
    reply({ tool: 'look' }),
    reply({ tool: 'finish', input: { title: 'Done' } }),
  ])
  const out = await drawDeath(h.opts)
  const errs = out.steps.filter((s) => s.error)
  assert.equal(errs.length, 6)
  assert.match(out.steps[1].result, /already exists/)
  assert.match(out.steps[5].result, new RegExp(`too long, max ${ART_FRAGMENT_LIMIT} chars`))
  assert.deepEqual(layersAt(out.steps).map((l) => l.id), ['sky'])
  // The model is told, with is_error.
  const last = h.calls[2].messages.at(-1)!.content as Anthropic.ToolResultBlockParam[]
  assert.equal(last[0].is_error, true)
})

test('loop: finish before a look is rejected; look limit enforced', async () => {
  const script: Anthropic.Message[] = [reply({ tool: 'finish', input: { title: 'Too soon' } }), reply({ tool: 'look' })]
  for (let i = 0; i < ART_MAX_LOOKS; i++) script.push(reply({ tool: 'look' }))
  script.push(reply({ tool: 'finish', input: { title: 'Ok' } }))
  const h = setup(script)
  const out = await drawDeath(h.opts)
  assert.equal(out.steps[0].error, true)
  assert.match(out.steps[0].result, /look at the canvas/i)
  const looks = out.steps.filter((s) => s.tool === 'look')
  assert.equal(looks.filter((s) => !s.error).length, ART_MAX_LOOKS)
  assert.equal(looks.filter((s) => s.error).length, 1)
  assert.equal(h.svgs.length, ART_MAX_LOOKS)
  assert.equal(out.title, 'Ok')
})

test('loop: a failed look reports the error text to the model', async () => {
  const h = setup([reply({ tool: 'look' }), reply({ tool: 'finish', input: { title: 'Fine' } })], {
    look: async () => ({ ok: false, error: 'no host connected' }),
  })
  const out = await drawDeath(h.opts)
  assert.match(out.steps[0].result, /no host connected/)
  // A look was attempted, so finish is allowed.
  assert.equal(out.steps[1].error, undefined)
})

test('loop: step cap forces a finish with a fallback title', async () => {
  const h = setup(() => reply(add(`l${counter++}`)))
  const out = await drawDeath(h.opts)
  assert.equal(out.steps.length, ART_MAX_STEPS)
  const last = out.steps.at(-1)!
  assert.equal(last.tool, 'finish')
  assert.equal(last.title, "Sam's last moment")
  assert.equal(out.title, "Sam's last moment")
  assert.equal(h.steps.length, ART_MAX_STEPS)
})

test('loop: API calls are capped at 20 even when the model never uses a tool', async () => {
  const h = setup(() => reply({ text: 'hmm' }))
  const out = await drawDeath(h.opts)
  assert.equal(h.calls.length, 20)
  assert.deepEqual(out.steps.map((s) => s.tool), ['finish'])
  assert.equal(out.title, "Sam's last moment")
})

test('loop: retries a turn once on 5xx and 429, then gives up', async () => {
  const boom = (status: number) => Object.assign(new Error(`server said no (sk-secret-key-123)`), { status })
  const ok = setup([boom(529), reply({ tool: 'look' }), boom(429), reply({ tool: 'finish', input: { title: 'T' } })])
  const out = await drawDeath(ok.opts)
  assert.equal(out.title, 'T')
  assert.equal(ok.calls.length, 4)

  const bad = setup([boom(500), boom(500)])
  await assert.rejects(drawDeath(bad.opts), (e: Error) => {
    assert.equal(e.name, 'ProviderError')
    assert.ok(!e.message.includes('sk-secret-key-123'))
    return true
  })
  assert.equal(bad.calls.length, 2)

  const client = setup([boom(401)])
  await assert.rejects(drawDeath(client.opts))
  assert.equal(client.calls.length, 1)
})

test('loop: an API failure after some steps keeps the drawing', async () => {
  const h = setup([reply(add('sky')), Object.assign(new Error('nope'), { status: 400 })])
  const out = await drawDeath(h.opts)
  assert.equal(out.steps.at(-1)!.tool, 'finish')
  assert.equal(out.steps.length, 2)
})

test('loop: abort rethrows the signal reason', async () => {
  const ac = new AbortController()
  const reason = new Error('room closed')
  const h = setup([reply(add('sky')), reply(add('ground'))], { signal: ac.signal, onStep: () => ac.abort(reason) })
  await assert.rejects(drawDeath(h.opts), (e) => e === reason)
  assert.equal(h.calls.length, 1)

  const pre = new AbortController()
  pre.abort(reason)
  await assert.rejects(drawDeath(setup([reply(add('x'))], { signal: pre.signal }).opts), (e) => e === reason)
})

test('mock: no key falls back to the scripted drawing', async () => {
  const steps: ArtStep[] = []
  let looked = 0
  const out = await drawDeath({
    baseUrl: 'x',
    mock: true,
    model: 'm',
    input: INPUT,
    look: async () => {
      looked++
      return PNG
    },
    onStep: (s) => steps.push(s),
    signal: new AbortController().signal,
    mockDelayMs: 1,
  })
  assert.equal(looked, 1)
  assert.deepEqual(out.steps, steps)
  assert.ok(out.steps.length >= 6 && out.steps.length <= ART_MAX_STEPS)
  assert.deepEqual(out.steps.map((s) => s.n), out.steps.map((_, i) => i + 1))
  assert.equal(out.steps.at(-1)!.tool, 'finish')
  assert.equal(out.title, "Sam's last moment")
  assert.ok(out.steps.every((s) => !s.error))
  assert.ok(layersAt(out.steps).some((l) => l.id === 'lava'), 'volcano picks the lava element')

  const other = await drawDeath({ baseUrl: 'x', mock: true, model: 'm', input: { ...INPUT, scenario: 'Grand piano day' }, look: async () => PNG, onStep: () => {}, signal: new AbortController().signal, mockDelayMs: 1 })
  assert.ok(layersAt(other.steps).some((l) => l.id === 'anvil'))
})

test('mock: honors the abort signal during its delays', async () => {
  const ac = new AbortController()
  const reason = new Error('stop')
  const started = Date.now()
  const p = drawDeath({ baseUrl: 'x', mock: true, model: 'm', input: INPUT, look: async () => PNG, onStep: () => {}, signal: ac.signal, mockDelayMs: 5_000 })
  setTimeout(() => ac.abort(reason), 20)
  await assert.rejects(p, (e) => e === reason)
  assert.ok(Date.now() - started < 1_000)
})
