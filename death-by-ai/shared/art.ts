/**
 * The artist agent's canvas, shared by the Worker and the React app.
 *
 * A drawing is the list of tool calls the agent made. Replaying the calls in
 * order gives the scene: named layers stacked in the order they were added.
 * Both sides replay the same way, so the screens can rebuild any point of the
 * drawing from its steps and the agent "looks" at exactly what the audience sees.
 *
 * Screens always show drawings through an <img> (a data: URL), which never runs
 * scripts or loads anything external. The sanitizer below is a second line of
 * defense and keeps fragments small and self-contained.
 */
import type { ArtStep } from './protocol.ts'

export const ART_WIDTH = 800
export const ART_HEIGHT = 500
/** Longest SVG fragment one add_shape / update_shape call may carry. */
export const ART_FRAGMENT_LIMIT = 2_400
export const ART_MAX_LAYERS = 40
/** Tool calls per drawing, including looks and the finish. */
export const ART_MAX_STEPS = 16
export const ART_MAX_LOOKS = 3
export const ART_LAYER_ID = /^[a-z][a-z0-9_-]{0,23}$/

export interface Layer {
  id: string
  svg: string
}

/** Replays steps (all of them, or the first `upTo`) into the ordered layer list. Rejected steps change nothing. */
export function layersAt(steps: readonly ArtStep[], upTo = steps.length): Layer[] {
  const layers: Layer[] = []
  for (const step of steps.slice(0, upTo)) applyStep(layers, step)
  return layers
}

/**
 * Applies one step to `layers` in place. Returns an error message when the
 * step is not allowed (the canvas is left unchanged), or null when it applied.
 */
export function applyStep(layers: Layer[], step: Pick<ArtStep, 'tool' | 'layer' | 'svg' | 'error'>): string | null {
  if (step.error) return null
  const at = step.layer ? layers.findIndex((l) => l.id === step.layer) : -1
  switch (step.tool) {
    case 'add_shape':
      if (!step.layer || !ART_LAYER_ID.test(step.layer)) return 'Layer ids are 1–24 characters: lowercase letters, digits, - and _, starting with a letter.'
      if (at !== -1) return `Layer "${step.layer}" already exists. Use update_shape to change it.`
      if (layers.length >= ART_MAX_LAYERS) return `The canvas already has ${ART_MAX_LAYERS} layers. Update or remove one instead.`
      if (!step.svg) return 'The SVG fragment is empty or was not allowed.'
      layers.push({ id: step.layer, svg: step.svg })
      return null
    case 'update_shape':
      if (at === -1) return `There is no layer "${step.layer ?? ''}".`
      if (!step.svg) return 'The SVG fragment is empty or was not allowed.'
      layers[at] = { id: layers[at].id, svg: step.svg }
      return null
    case 'remove_shape':
      if (at === -1) return `There is no layer "${step.layer ?? ''}".`
      layers.splice(at, 1)
      return null
    default:
      return null
  }
}

/** The full SVG document for a set of layers, on a white background. */
export function composeSvg(layers: readonly Layer[]): string {
  const body = layers.map((l) => `<g id="${l.id}">${l.svg}</g>`).join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ART_WIDTH} ${ART_HEIGHT}" width="${ART_WIDTH}" height="${ART_HEIGHT}" ` +
    `font-family="Arial, Helvetica, sans-serif"><rect width="100%" height="100%" fill="#ffffff"/>${body}</svg>`
  )
}

/** A data: URL for an <img>. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const BLOCKED_ELEMENTS = /<\s*\/?\s*(script|foreignobject|iframe|object|embed|image|img|audio|video|use|style|link|meta|animate\w*|set|svg|html|body|a)\b[^>]*>/gi
const EVENT_ATTRS = /\s(on[a-z]+|style)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi
const LINK_ATTRS = /\s((?:xlink:)?href)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi
const EXTERNAL_URL = /url\(\s*(['"]?)(?!#)[^)]*\)/gi
const COMMENTS = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE[^>]*>|<\?[\s\S]*?\?>/gi

/**
 * Strips anything that could run code, load a resource or restyle the page,
 * and caps the length. Returns '' when nothing drawable is left. Gradients,
 * patterns and filters inside a fragment are allowed; url(#id) references stay,
 * external url(...) references are dropped.
 */
export function sanitizeFragment(svg: unknown): string {
  if (typeof svg !== 'string') return ''
  const clean = svg
    .replace(COMMENTS, '')
    .replace(BLOCKED_ELEMENTS, '')
    .replace(EVENT_ATTRS, '')
    .replace(LINK_ATTRS, (match, _name: string, value: string) => (/^["']?#/.test(value) ? match : ''))
    .replace(EXTERNAL_URL, 'none')
    .trim()
  if (clean.length > ART_FRAGMENT_LIMIT || !/<[a-z]/i.test(clean)) return ''
  return clean
}
