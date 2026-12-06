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
 * Call it from the renderer's animation loop: render passes (`pass()`) update once per animation
 * frame, so outside the loop they would show the previous frame, stretched to the new size.
 *
 * @param options - Renderer, camera, size and render callback.
 * @returns The encoded PNG.
 * @throws Error when the canvas cannot be encoded.
 */
export async function renderStill(options: StillOptions): Promise<Blob> {
  const { renderer, camera, width, height } = options
  const size = renderer.getSize(new Vector2())
  const ratio = renderer.getPixelRatio()
  const aspect = camera.aspect
  renderer.setPixelRatio(1)
  renderer.setSize(width, height, false)
  camera.aspect = width / height
  camera.updateProjectionMatrix()
  options.render()
  // The canvas bitmap is copied synchronously by toBlob(); encoding continues in the background.
  const pending = new Promise<Blob>((resolve, reject) => {
    renderer.domElement.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))), 'image/png')
  })
  renderer.setPixelRatio(ratio)
  renderer.setSize(size.x, size.y, false)
  camera.aspect = aspect
  camera.updateProjectionMatrix()
  return pending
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
