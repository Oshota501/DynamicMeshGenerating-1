/**
 * Options for meshes that triangulate a signed distance field.
 *
 * @packageDocumentation
 */

import type { WebGPURenderer } from 'three/webgpu'
import type { Bounds3, SdfNode } from '../field/types.js'

/** Options for `DynamicMeshGenerator.fromSdf()`. */
export interface SdfMeshOptions {
  /** Initialised WebGPU renderer shared by generation and drawing. */
  readonly renderer: WebGPURenderer
  /** The shape, evaluated in the mesh's local coordinates. Negative inside, zero on the surface. */
  readonly field: SdfNode
  /** Local axis aligned box that is sampled. No triangles are generated outside it. Fixed at creation. */
  readonly bounds: Bounds3
  /** Positive integer cell counts along X, Y and Z. Each axis has `cells[axis] + 1` sample points. Fixed at creation. */
  readonly cells: readonly [x: number, y: number, z: number]
  /** Colour as an integer from `0x000000` to `0xffffff`. Defaults to `0xffffff`. */
  readonly color?: number
}
