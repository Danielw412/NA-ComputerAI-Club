import { useEffect, useMemo, useState } from 'react'
import { composeSvg, layersAt, svgDataUrl } from '../../shared/art.ts'
import type { ArtStep, ArtView } from '../../shared/protocol.ts'
import { useReducedMotion, useStickToBottom } from '../lib/hooks.ts'

const REPLAY_MS = 700
const FRAGMENT_SHOWN = 72

const finished = (art: ArtView) => art.status === 'done' || art.status === 'failed'

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/** The call as the agent wrote it, e.g. add_shape("lava", <path d="M0 400…"/>). */
function callText(step: ArtStep): string {
  const quote = (value: string | undefined) => JSON.stringify(value ?? '')
  switch (step.tool) {
    case 'add_shape':
    case 'update_shape':
      return `${step.tool}(${quote(step.layer)}, ${clip(step.svg ?? '', FRAGMENT_SHOWN)})`
    case 'remove_shape':
      return `remove_shape(${quote(step.layer)})`
    case 'finish':
      return `finish(${quote(clip(step.title ?? '', 60))})`
    default:
      return 'look()'
  }
}

const STATUS_TEXT = { queued: 'Waiting', drawing: 'Drawing', done: 'Finished', failed: 'Stopped early' } as const

/**
 * One drawing and the agent's tool calls that built it. Live drawings update as steps
 * arrive; a drawing that is already finished on mount is replayed step by step.
 * The canvas is always an <img> of a data: URL, never injected markup.
 */
export function ArtPanel({ art, compact = false, stacked = false }: { art: ArtView; compact?: boolean; stacked?: boolean }) {
  const reduced = useReducedMotion()
  const total = art.steps.length
  // Decided once: a drawing that finishes while on screen is not replayed.
  const [replay] = useState(() => finished(art) && total > 0 && !reduced)
  const [replayed, setReplayed] = useState(0)
  const shown = replay ? Math.min(replayed, total) : total
  const replaying = replay && shown < total

  useEffect(() => {
    if (!replaying) return
    const timer = setTimeout(() => setReplayed((n) => n + 1), REPLAY_MS)
    return () => clearTimeout(timer)
  }, [replaying, replayed])

  const layers = useMemo(() => layersAt(art.steps, shown), [art.steps, shown])
  const canvas = useMemo(() => svgDataUrl(composeSvg(layers)), [layers])
  const visible = art.steps.slice(0, shown)
  const log = useStickToBottom<HTMLDivElement>(shown)

  const finish = art.steps.find((s) => s.tool === 'finish' && !s.error)
  const title = art.title || finish?.title || ''
  const complete = !replaying && finished(art)
  const live = !complete && (art.status === 'drawing' || replaying)
  const waiting = shown === 0 && !replaying
  const status = replaying ? 'Drawing' : STATUS_TEXT[art.status]

  return (
    <section
      className={`art${compact ? ' art-compact' : ''}${stacked ? ' art-stacked' : ''}`}
      aria-label="Artist agent"
    >
      <div className="art-canvas">
        <div className="art-frame">
          {waiting ? (
            <p className="art-wait">{art.status === 'failed' ? 'The artist could not draw this one.' : 'The artist is getting ready.'}</p>
          ) : (
            <img className="art-img" src={canvas} alt={title ? `Drawing: ${title}` : 'The drawing so far'} />
          )}
        </div>
        {complete && title && <p className="display art-title">{title}</p>}
      </div>

      <div className="art-side">
        <div className="art-head">
          <span className="display art-name">Artist agent</span>
          <span className={`status ${live ? 'status-live' : complete && art.status === 'done' ? 'status-done' : ''}`}>
            <span className="status-dot" aria-hidden="true" />
            <span className="status-text">{status}</span>
          </span>
          {replaying && (
            <button className="link link-quiet art-skip" onClick={() => setReplayed(total)}>
              Skip to the end
            </button>
          )}
        </div>
        <div className="art-log-wrap">
          <div ref={log} className="art-log trace-scroll" role="log" aria-live="off" aria-label="Tool calls">
            {visible.length === 0 && <p className="art-entry-note">{art.status === 'queued' ? 'Waiting for its turn.' : 'Waiting for the first tool call.'}</p>}
            {visible.map((step, i) => (
              <StepEntry key={step.n} step={step} thumb={step.tool === 'look' && !step.error ? svgDataUrl(composeSvg(layersAt(art.steps, i + 1))) : null} />
            ))}
            {live && <span className="cursor" aria-hidden="true" />}
          </div>
        </div>
      </div>
    </section>
  )
}

function StepEntry({ step, thumb }: { step: ArtStep; thumb: string | null }) {
  const look = step.tool === 'look'
  return (
    <div className={`art-entry${step.error ? ' art-entry-error' : ''}${look ? ' art-entry-look' : ''}`}>
      {step.note && <p className="art-entry-note">{step.note}</p>}
      <div className="art-call">
        <span className="art-n">{step.n}</span>
        {look && <span className="art-tag">Look</span>}
        <code className="art-code">{callText(step)}</code>
      </div>
      <div className="art-result">
        {thumb && <img className="art-thumb" src={thumb} alt="What the artist saw" />}
        <p className="art-result-text">
          {step.error && <strong>Rejected. </strong>}
          {step.result}
        </p>
      </div>
    </div>
  )
}
