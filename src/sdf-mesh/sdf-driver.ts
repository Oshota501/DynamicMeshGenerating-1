/**
 * Drives a mesh whose triangles are regenerated from an SDF every tick and drawn indirectly.
 *
 * @packageDocumentation
 */

import { storage, transformNormalToView, uniform, vertexIndex } from 'three/tsl'
import {
  Box3,
  BufferGeometry,
  IndirectStorageBufferAttribute,
  Sphere,
  StorageBufferAttribute,
  Vector3,
  type MeshStandardNodeMaterial,
  type WebGPURenderer,
} from 'three/webgpu'
import { sdfStructureKey } from '../field/sdf.js'
import type { Bounds3, SdfNode } from '../field/types.js'
import { checkLimits, GpuSdfField, requireWebGPU, type DeviceLimits, type TslNode } from '../gpu/index.js'
import type { MeshDriver } from '../dynamic-mesh/driver.js'
import { buildMarchingTetrahedra } from './marching-tetrahedra.js'

/** Maximum triangles one cell can emit (6 tetrahedra × 2). */
export const MAX_TRIANGLES_PER_CELL = 12

/** Maximum vertices one cell can emit. */
export const MAX_VERTICES_PER_CELL = MAX_TRIANGLES_PER_CELL * 3

/** Initial indirect draw arguments: `vertexCount, instanceCount, firstVertex, firstInstance`. */
const DRAW_RESET = [0, 1, 0, 0] as const

/** Storage buffers bound by the marching shader besides those of the field. */
const BASE_STORAGE_BUFFERS = 3

/**
 * Computes the vertex capacity for a grid and checks it against the device limits.
 *
 * @param cells - Validated cell counts.
 * @param limits - Device limits.
 * @param fieldBuffers - Storage buffers used by the field.
 * @returns The vertex capacity.
 * @throws RangeError when the grid is too large for the device or for 32 bit counters.
 */
export function sdfCapacity(cells: readonly [number, number, number], limits: DeviceLimits, fieldBuffers: number): number {
  const cellCount = cells[0] * cells[1] * cells[2]
  const vertices = cellCount * MAX_VERTICES_PER_CELL
  if (!Number.isSafeInteger(vertices) || vertices > 0xffffffff) {
    throw new RangeError(`cells ${cells.join('x')} need ${vertices} vertices, more than a u32 counter can hold`)
  }
  checkLimits(limits, vertices * 16, BASE_STORAGE_BUFFERS + fieldBuffers, cellCount, `SDF grid ${cells.join('x')}`)
  return vertices
}

/**
 * Checks that neighbouring grid points stay distinct in 32 bit floats, as the GPU computes them.
 *
 * @param bounds - Validated sampling box.
 * @param cells - Validated cell counts.
 * @throws RangeError when the step is not finite and positive or neighbouring points collapse.
 */
export function checkGridPrecision(bounds: Bounds3, cells: readonly [number, number, number]): void {
  for (let a = 0; a < 3; a++) {
    const min = Math.fround(bounds.min[a] as number)
    const max = Math.fround(bounds.max[a] as number)
    const step = Math.fround((max - min) / (cells[a] as number))
    const n = cells[a] as number
    const first = Math.fround(min + step)
    const last = Math.fround(min + Math.fround(n * step))
    const beforeLast = Math.fround(min + Math.fround((n - 1) * step))
    if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(last) || first <= min || last <= beforeLast) {
      throw new RangeError(`bounds and cells on axis ${a} give grid points that 32 bit floats cannot tell apart`)
    }
  }
}

/** GPU work for an SDF mesh. */
export class SdfDriver implements MeshDriver {
  /** Renderer used for compute dispatches. */
  private readonly renderer: WebGPURenderer
  /** Validated sampling box. */
  private readonly bounds: Bounds3
  /** Validated cell counts. */
  private readonly cells: readonly [number, number, number]
  /** Device limits. */
  private readonly limits: DeviceLimits
  /** Output positions, `vec4` per vertex. */
  private readonly positions: StorageBufferAttribute
  /** Output normals, `vec4` per vertex. */
  private readonly normals: StorageBufferAttribute
  /** Indirect draw arguments, also the atomic vertex counter. */
  private readonly drawArgs: IndirectStorageBufferAttribute
  /** Vertex capacity. */
  private readonly capacity: number
  /** Time uniform in seconds. */
  private readonly time = uniform(0)
  /** Current compiled field. */
  private gpuField: GpuSdfField
  /** Current compute node. */
  private compute: TslNode
  /** Field to apply on the next tick, if any. */
  private pending: SdfNode | null = null

  /**
   * Allocates buffers sized for the worst case, builds the compute shader and wires the material.
   *
   * @param renderer - Initialised WebGPU renderer.
   * @param field - Validated tree.
   * @param bounds - Validated sampling box.
   * @param cells - Validated cell counts.
   * @param geometry - Geometry owned by the mesh.
   * @param material - Material owned by the mesh.
   * @throws RangeError when the grid exceeds the device limits.
   */
  constructor(
    renderer: WebGPURenderer,
    field: SdfNode,
    bounds: Bounds3,
    cells: readonly [number, number, number],
    geometry: BufferGeometry,
    material: MeshStandardNodeMaterial,
  ) {
    this.limits = requireWebGPU(renderer)
    this.renderer = renderer
    this.bounds = bounds
    this.cells = cells
    checkGridPrecision(bounds, cells)
    this.gpuField = new GpuSdfField(field, this.time)
    try {
      this.capacity = sdfCapacity(cells, this.limits, this.gpuField.storageBufferCount)
    } catch (error) {
      this.gpuField.dispose()
      throw error
    }
    this.positions = new StorageBufferAttribute(new Float32Array(this.capacity * 4), 4)
    this.normals = new StorageBufferAttribute(new Float32Array(this.capacity * 4), 4)
    this.drawArgs = new IndirectStorageBufferAttribute(new Uint32Array(DRAW_RESET), 1)

    // The vertex shader reads the storage buffers by vertex index and the GPU written vertex count
    // drives an indirect draw. The position buffer is also registered as the geometry's `position`
    // so three.js sees a regular non indexed geometry with `capacity` vertices.
    geometry.setAttribute('position', this.positions)
    geometry.setIndirect(this.drawArgs)
    const box = new Box3(new Vector3(...bounds.min), new Vector3(...bounds.max))
    geometry.boundingBox = box
    geometry.boundingSphere = box.getBoundingSphere(new Sphere())

    const readPositions = storage(this.positions, 'vec4', this.capacity).toReadOnly()
    const readNormals = storage(this.normals, 'vec4', this.capacity).toReadOnly()
    material.positionNode = readPositions.element(vertexIndex).xyz
    material.normalNode = transformNormalToView(readNormals.element(vertexIndex).xyz).toVarying('vDmgNormal').normalize()

    this.compute = this.buildCompute()
  }

  /**
   * SDF meshes cannot change to a height grid.
   *
   * @throws Error always.
   */
  setProfile(): void {
    throw new Error('setProfile() is only available on height field meshes created with new DynamicMeshGenerator()')
  }

  /**
   * Queues a tree for the next {@link tick}.
   *
   * @param field - Validated tree.
   */
  setField(field: SdfNode): void {
    this.pending = field
  }

  /**
   * Applies a pending tree, resets the indirect arguments and dispatches the triangulation.
   *
   * @param timeSeconds - Finite time in seconds.
   */
  tick(timeSeconds: number): void {
    if (this.pending) {
      const field = this.pending
      this.pending = null
      if (sdfStructureKey(field) === this.gpuField.key) {
        this.gpuField.update(field)
      } else {
        const next = new GpuSdfField(field, this.time)
        try {
          sdfCapacity(this.cells, this.limits, next.storageBufferCount)
        } catch (error) {
          next.dispose()
          throw error
        }
        this.compute.dispose?.()
        this.gpuField.dispose()
        this.gpuField = next
        this.compute = this.buildCompute()
      }
    }
    this.time.value = timeSeconds
    // Upload the reset before the dispatch; resetting inside the shader would race other workgroups.
    ;(this.drawArgs.array as Uint32Array).set(DRAW_RESET)
    this.drawArgs.needsUpdate = true
    void this.renderer.compute(this.compute)
  }

  /** Frees the storage buffers, the field buffers and the compute shader. */
  dispose(): void {
    this.compute.dispose?.()
    this.gpuField.dispose()
    this.positions.dispose()
    this.normals.dispose()
    this.drawArgs.dispose()
  }

  /**
   * Builds the triangulation shader for the current field.
   *
   * @returns The compute node.
   */
  private buildCompute(): TslNode {
    return buildMarchingTetrahedra({
      field: this.gpuField.fieldFunction(),
      bounds: this.bounds,
      cells: this.cells,
      positions: storage(this.positions, 'vec4', this.capacity),
      normals: storage(this.normals, 'vec4', this.capacity),
      counter: storage(this.drawArgs, 'uint', DRAW_RESET.length).toAtomic(),
    })
  }
}
