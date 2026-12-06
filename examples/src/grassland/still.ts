/**
 * High resolution stills: renders one frame at a chosen size (up to 8K) and encodes the canvas as PNG.
 *
 * @packageDocumentation
 */

import { Vector2, type PerspectiveCamera, type WebGPURenderer } from 'three/webgpu'

/** Options for {@link renderStill}. */
export interface StillOptions {
  /** Initialised renderer that draws to its canvas. */
  readonly renderer: WebGPURenderer
  /** Camera whose aspect ratio is adapted to the image. */
  readonly camera: PerspectiveCamera
  /** Image width in pixels (at most the device's `maxTextureDimension2D`). */
  readonly width: number
  /** Image height in pixels. */
  readonly height: number
  /** Renders one frame to the canvas (update uniforms, tick meshes, run the pipeline). */
  readonly render: () => void
}

/**
 * Renders one frame at the requested size and returns it as a PNG blob. The canvas keeps its CSS
 * size; its drawing buffer is resized for the frame and restored right after the snapshot is taken.
 * The pixel ratio, the drawing buffer size and the camera's aspect ratio are restored before this
 * function returns, also when rendering throws.
 * Call it from the renderer's animation loop: render passes (`pass()`) update once per animation
 * frame, so outside the loop they would show the previous frame, stretched to the new size.
 *
 * @param options - Renderer, camera, size and render callback.
 * @returns The encoded PNG. Rejects with the error thrown by `options.render`, or with an `Error`
 *   when the canvas cannot be encoded.
 */
export async function renderStill(options: StillOptions): Promise<Blob> {
  const { renderer, camera, width, height } = options
  const size = renderer.getSize(new Vector2())
  const ratio = renderer.getPixelRatio()
  const aspect = camera.aspect
  try {
    // One call sets the size and the pixel ratio together, so the canvas never takes an intermediate size.
    renderer.setDrawingBufferSize(width, height, 1)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    options.render()
    // The canvas bitmap is copied synchronously by toBlob(); encoding continues in the background,
    // so the finally block may restore the canvas before the PNG is ready.
    const pending = new Promise<Blob>((resolve, reject) => {
      renderer.domElement.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))), 'image/png')
    })
    return pending
  } finally {
    renderer.setDrawingBufferSize(size.x, size.y, ratio)
    camera.aspect = aspect
    camera.updateProjectionMatrix()
  }
}

/**
 * Returns the largest width or height a still can have on the renderer's device: its
 * `maxTextureDimension2D` limit.
 *
 * @param renderer - Initialised renderer.
 * @returns The limit in pixels, or `Infinity` when the renderer does not use the WebGPU backend.
 */
export function maxStillDimension(renderer: WebGPURenderer): number {
  const backend = renderer.backend as unknown as { device?: { limits?: { maxTextureDimension2D?: number } } }
  return backend.device?.limits?.maxTextureDimension2D ?? Number.POSITIVE_INFINITY
}

/**
 * Converts a blob to a data URL.
 *
 * @param blob - Blob to convert.
 * @returns The data URL.
 */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(blob)
  })
}

/**
 * Offers a blob as a file download.
 *
 * @param blob - File contents.
 * @param name - Suggested file name.
 */
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}
