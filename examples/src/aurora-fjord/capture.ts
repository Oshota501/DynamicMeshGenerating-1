/**
 * Screenshot hook for the README images. Unlike the shared `examples/src/capture.ts`, which reads a
 * linear render target, this renders the whole pipeline (bloom, tone mapping and dithering) into an
 * 8 bit target and reads back the bytes that the canvas would show. Only installed when the page URL
 * contains `?capture`.
 *
 * @packageDocumentation
 */
import { RenderTarget, UnsignedByteType, type WebGPURenderer } from 'three/webgpu'

/**
 * Installs `window.capture(timeSeconds, raw)`. It draws the frame at the given time and returns a
 * PNG data URL, or base64 RGBA bytes when `raw` is true (used to assemble GIFs).
 *
 * @param renderer - Renderer whose drawing buffer size is captured.
 * @param draw - Draws the frame at a time in seconds through the render pipeline into the current
 *   render target.
 */
export function installCapture(renderer: WebGPURenderer, draw: (timeSeconds: number) => void): void {
  if (!new URLSearchParams(location.search).has('capture')) return
  ;(window as unknown as { capture: (t: number, raw?: boolean) => Promise<string> }).capture = async (
    timeSeconds: number,
    raw = false,
  ) => {
    const width = renderer.domElement.width
    const height = renderer.domElement.height
    const target = new RenderTarget(width, height, { type: UnsignedByteType })
    renderer.setRenderTarget(target)
    draw(timeSeconds)
    renderer.setRenderTarget(null)
    const bytes = new Uint8ClampedArray(await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height) as Uint8Array)
    target.dispose()
    for (let i = 3; i < bytes.length; i += 4) bytes[i] = 255
    if (raw) {
      let binary = ''
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      return btoa(binary)
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('2D canvas is unavailable')
    context.putImageData(new ImageData(bytes, width, height), 0, 0)
    return canvas.toDataURL('image/png')
  }
}
