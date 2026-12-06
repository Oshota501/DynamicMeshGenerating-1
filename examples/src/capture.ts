/**
 * Screenshot helper used to produce the README images in a headless browser.
 * Renders one frame into a half float render target, reads it back, converts linear colour to sRGB
 * and returns a PNG data URL (or base64 RGBA bytes when `raw` is true). Only installed when the page URL contains `?capture`.
 */
import { HalfFloatType, RenderTarget, type Camera, type Scene, type WebGPURenderer } from 'three/webgpu'

/**
 * Converts an IEEE half float to a number.
 *
 * @param h - 16 bit half float bits.
 * @returns The decoded value.
 */
function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1
  const e = (h >> 10) & 0x1f
  const f = h & 0x3ff
  if (e === 0) return s * 2 ** -14 * (f / 1024)
  if (e === 31) return f ? NaN : s * Infinity
  return s * 2 ** (e - 15) * (1 + f / 1024)
}

/**
 * Encodes a linear value with the sRGB transfer function.
 *
 * @param x - Linear value.
 * @returns 8 bit sRGB value.
 */
function linearToSrgb8(x: number): number {
  const c = Math.min(Math.max(x, 0), 1)
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
  return Math.round(s * 255)
}

/**
 * Installs `window.capture(timeSeconds)` when the URL contains `?capture`.
 *
 * @param renderer - Initialised renderer.
 * @param scene - Scene to render.
 * @param camera - Camera to render with.
 * @param beforeRender - Called with the capture time before rendering, typically to tick dynamic meshes.
 */
export function installCapture(
  renderer: WebGPURenderer,
  scene: Scene,
  camera: Camera,
  beforeRender: (timeSeconds: number) => void,
): void {
  if (!new URLSearchParams(location.search).has('capture')) return
  ;(window as unknown as { capture: (t: number, raw?: boolean) => Promise<string> }).capture = async (
    timeSeconds: number,
    raw = false,
  ) => {
    const width = renderer.domElement.width
    const height = renderer.domElement.height
    const target = new RenderTarget(width, height, { type: HalfFloatType, samples: 4 })
    renderer.setRenderTarget(target)
    beforeRender(timeSeconds)
    renderer.render(scene, camera)
    const pixels = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)) as Uint16Array
    renderer.setRenderTarget(null)
    target.dispose()
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('2D canvas is unavailable')
    const image = context.createImageData(width, height)
    for (let i = 0; i < width * height; i++) {
      for (let k = 0; k < 3; k++) image.data[i * 4 + k] = linearToSrgb8(halfToFloat(pixels[i * 4 + k] ?? 0))
      image.data[i * 4 + 3] = 255
    }
    if (raw) {
      // Base64 of the raw RGBA bytes, used to assemble animated GIFs.
      let binary = ''
      for (let i = 0; i < image.data.length; i += 0x8000) {
        binary += String.fromCharCode(...image.data.subarray(i, i + 0x8000))
      }
      return btoa(binary)
    }
    context.putImageData(image, 0, 0)
    return canvas.toDataURL('image/png')
  }
}
