import { ART_HEIGHT, ART_WIDTH, svgDataUrl } from '../../shared/art.ts'

const LOAD_TIMEOUT_MS = 8_000

/** Draws a full SVG document onto a white canvas and returns it as base64 JPEG, or null when it does not load. */
export function rasterize(svg: string): Promise<{ type: 'image/jpeg'; data: string } | null> {
  return new Promise((resolve) => {
    const image = new Image()
    const timer = setTimeout(() => resolve(null), LOAD_TIMEOUT_MS)
    image.onload = () => {
      clearTimeout(timer)
      try {
        const canvas = document.createElement('canvas')
        canvas.width = ART_WIDTH
        canvas.height = ART_HEIGHT
        const context = canvas.getContext('2d')
        if (!context) return resolve(null)
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, ART_WIDTH, ART_HEIGHT)
        context.drawImage(image, 0, 0, ART_WIDTH, ART_HEIGHT)
        const url = canvas.toDataURL('image/jpeg', 0.85)
        resolve({ type: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) })
      } catch {
        resolve(null)
      }
    }
    image.onerror = () => {
      clearTimeout(timer)
      resolve(null)
    }
    image.src = svgDataUrl(svg)
  })
}
