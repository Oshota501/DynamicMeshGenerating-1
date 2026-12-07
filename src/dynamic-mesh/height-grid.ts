/**
 * Fixed grid meshes deformed on the GPU by a height profile.
 *
 * @packageDocumentation
 */

import { Fn, If, Return, float, instanceIndex, normalize, storage, transformNormalToView, uniform, vec3, vec4 } from 'three/tsl'
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Sphere,
  StorageBufferAttribute,
  Vector3,
  type MeshStandardNodeMaterial,
  type WebGPURenderer,
} from 'three/webgpu'
import { requireInteger, requirePositive, requireTuple, heightBound } from '../height-field/profile.js'
import type { HeightProfile, SurfaceOrientation } from '../height-field/types.js'
import { checkLimits, GpuHeightProfile, heightStructureKey, requireWebGPU, WORKGROUP_SIZE, type TslNode } from '../gpu/index.js'
import type { Vec2 } from '../field/types.js'
import type { MeshDriver } from './driver.js'

/** Describes the fixed grid of a height field mesh. */
export interface GridSurface {
  /** `xz` faces `+Y` (seas, floors); `xy` faces `+Z` (walls). */
  readonly orientation: SurfaceOrientation
  /** Positive width and height of the whole grid in scene units, centred on the local origin. */
  readonly size: Vec2
  /** Positive integer cell counts along `u` and `v`. The grid has `(u + 1) * (v + 1)` vertices. */
  readonly segments: readonly [u: number, v: number]
}

/**
 * Validates a grid description and returns a frozen copy.
 *
 * @param surface - The grid to validate.
 * @returns A validated snapshot.
 * @throws RangeError when the orientation, size or segment counts are invalid.
 */
export function validateGridSurface(surface: GridSurface): GridSurface {
  if (typeof surface !== 'object' || surface === null) throw new RangeError('surface must be an object')
  if (surface.orientation !== 'xz' && surface.orientation !== 'xy') {
    throw new RangeError("surface.orientation must be 'xz' or 'xy'")
  }
  const size = requireTuple(surface.size, 2, 'surface.size')
  size.forEach((s, i) => requirePositive(s, `surface.size[${i}]`))
  const segments = requireTuple(surface.segments, 2, 'surface.segments')
  segments.forEach((s, i) => requireInteger(s, `surface.segments[${i}]`, 1))
  return Object.freeze({
    orientation: surface.orientation,
    size: Object.freeze(size as unknown as Vec2),
    segments: Object.freeze(segments as unknown as readonly [number, number]),
  })
}

/**
 * Drives a fixed grid: one compute invocation per vertex writes the position and the analytic normal.
 */
export class HeightGridDriver implements MeshDriver {
  /** Renderer used for compute dispatches. */
  private readonly renderer: WebGPURenderer
  /** Validated grid description. */
  readonly surface: GridSurface
  /** Owned geometry. */
  private readonly geometry: BufferGeometry
  /** Number of grid vertices. */
  private readonly vertexCount: number
  /** Output positions, `vec4` per vertex. */
  private readonly positions: StorageBufferAttribute
  /** Output normals, `vec4` per vertex. */
  private readonly normals: StorageBufferAttribute
  /** Time uniform in seconds. */
  private readonly time = uniform(0)
  /** Device limits used when rebuilding the compute shader. */
  private readonly storageLimit: number
  /** Current GPU profile. */
  private gpuProfile: GpuHeightProfile
  /** Current compute node. */
  private compute: TslNode
  /** Profile to apply on the next tick, if any. */
  private pending: HeightProfile | null = null
  /** The profile most recently passed to the constructor or {@link setProfile}, applied or pending. */
  latestProfile: HeightProfile
  /** Number of times a profile with a different structure replaced the GPU code. */
  private structureVersion = 0

  /**
   * Creates the grid, storage buffers and compute shader, and wires the material to the buffers.
   *
   * @param renderer - Initialised WebGPU renderer.
   * @param surface - Validated grid description.
   * @param profile - Validated height profile.
   * @param geometry - Geometry owned by the mesh; attributes are added here.
   * @param material - Material owned by the mesh; position and normal nodes are set here.
   * @throws RangeError when the grid exceeds the device limits.
   */
  constructor(
    renderer: WebGPURenderer,
    surface: GridSurface,
    profile: HeightProfile,
    geometry: BufferGeometry,
    material: MeshStandardNodeMaterial,
  ) {
    const limits = requireWebGPU(renderer)
    this.renderer = renderer
    this.surface = surface
    this.geometry = geometry
    const [su, sv] = surface.segments
    this.vertexCount = (su + 1) * (sv + 1)
    const indexCount = su * sv * 6
    this.storageLimit = limits.maxStorageBuffersPerShaderStage
    checkLimits(limits, this.vertexCount * 16, 2 + (profile.heightMap ? 1 : 0), this.vertexCount, 'height field grid')
    checkLimits(limits, indexCount * 4, 0, 0, 'height field grid')

    // Flat grid used for the index buffer, default attributes and the initial bounds.
    const base = new Float32Array(this.vertexCount * 3)
    const baseNormal = new Float32Array(this.vertexCount * 3)
    const xz = surface.orientation === 'xz'
    for (let row = 0; row <= sv; row++) {
      for (let col = 0; col <= su; col++) {
        const i = row * (su + 1) + col
        const u = -surface.size[0] / 2 + (col * surface.size[0]) / su
        const v = -surface.size[1] / 2 + (row * surface.size[1]) / sv
        base.set(xz ? [u, 0, v] : [u, v, 0], i * 3)
        baseNormal.set(xz ? [0, 1, 0] : [0, 0, 1], i * 3)
      }
    }
    const index = this.vertexCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount)
    let k = 0
    for (let row = 0; row < sv; row++) {
      for (let col = 0; col < su; col++) {
        const a = row * (su + 1) + col
        const b = a + su + 1
        const c = a + 1
        const d = b + 1
        // Counter clockwise when seen from +Y (xz) or +Z (xy).
        if (xz) index.set([a, b, c, c, b, d], k)
        else index.set([a, c, b, c, d, b], k)
        k += 6
      }
    }
    geometry.setIndex(new BufferAttribute(index, 1))
    geometry.setAttribute('position', new BufferAttribute(base, 3))
    geometry.setAttribute('normal', new BufferAttribute(baseNormal, 3))

    this.positions = new StorageBufferAttribute(new Float32Array(this.vertexCount * 4), 4)
    this.normals = new StorageBufferAttribute(new Float32Array(this.vertexCount * 4), 4)
    material.positionNode = storage(this.positions, 'vec4', this.vertexCount).toAttribute().xyz
    material.normalNode = transformNormalToView(storage(this.normals, 'vec4', this.vertexCount).toAttribute().xyz)
      .toVarying('vDmgNormal')
      .normalize()

    this.latestProfile = profile
    this.gpuProfile = new GpuHeightProfile(profile, this.time)
    this.compute = this.buildCompute()
    this.setBounds(profile)
  }

  /**
   * How many times {@link tick} has rebuilt the GPU code because the wave count or the height map
   * resolution changed. Nodes from {@link sample} belong to the version current when they were made.
   */
  get version(): number {
    return this.structureVersion
  }

  /**
   * Builds TSL nodes that evaluate the current height function at a point of the surface plane.
   * They read the same uniforms and map buffer as the compute shader that moves the vertices.
   *
   * @param u - TSL float `u` coordinate in the mesh's local space.
   * @param v - TSL float `v` coordinate in the mesh's local space.
   * @returns Height, gradient and unit normal nodes in the mesh's local space.
   */
  sample(u: TslNode, v: TslNode): { height: TslNode; gradient: TslNode; normal: TslNode } {
    // Inline code, not the WGSL function of the compute shader: three.js reuses a function's code in
    // later shaders without declaring the uniforms it reads, so each shader evaluates its own copy.
    const profile = this.gpuProfile
    const hg = Fn(() => profile.evaluate(u, v))()
    const normal =
      this.surface.orientation === 'xz'
        ? normalize(vec3(hg.y.negate(), 1, hg.z.negate()))
        : normalize(vec3(hg.y.negate(), hg.z.negate(), 1))
    return { height: hg.x, gradient: hg.yz, normal }
  }

  /**
   * Queues a profile for the next {@link tick}.
   *
   * @param profile - Validated profile.
   */
  setProfile(profile: HeightProfile): void {
    this.pending = profile
    this.latestProfile = profile
  }

  /**
   * Height grids cannot change to an SDF.
   *
   * @throws Error always.
   */
  setField(): void {
    throw new Error('setField() is only available on meshes created with DynamicMeshGenerator.fromSdf()')
  }

  /**
   * Applies a pending profile and dispatches one compute pass that updates every vertex.
   *
   * @param timeSeconds - Finite time in seconds.
   */
  tick(timeSeconds: number): void {
    if (this.pending) {
      const profile = this.pending
      this.pending = null
      if (heightStructureKey(profile) === this.gpuProfile.key) {
        this.gpuProfile.update(profile)
      } else {
        const next = new GpuHeightProfile(profile, this.time)
        if (2 + next.storageBufferCount > this.storageLimit) {
          next.dispose()
          throw new RangeError('height profile needs more storage buffers than the device allows')
        }
        this.compute.dispose?.()
        this.gpuProfile.dispose()
        this.gpuProfile = next
        this.compute = this.buildCompute()
        this.structureVersion += 1
      }
      this.setBounds(profile)
    }
    this.time.value = timeSeconds
    void this.renderer.compute(this.compute)
  }

  /** Frees the storage buffers and the compute shader. */
  dispose(): void {
    this.compute.dispose?.()
    this.gpuProfile.dispose()
    this.positions.dispose()
    this.normals.dispose()
  }

  /**
   * Sets the geometry bounds so that they contain the deformed grid.
   *
   * @param profile - Validated profile.
   */
  private setBounds(profile: HeightProfile): void {
    const h = heightBound(profile)
    const [w, d] = this.surface.size
    const min = this.surface.orientation === 'xz' ? new Vector3(-w / 2, -h, -d / 2) : new Vector3(-w / 2, -d / 2, -h)
    const max = this.surface.orientation === 'xz' ? new Vector3(w / 2, h, d / 2) : new Vector3(w / 2, d / 2, h)
    const box = new Box3(min, max)
    this.geometry.boundingBox = box
    this.geometry.boundingSphere = box.getBoundingSphere(new Sphere())
  }

  /**
   * Builds the per vertex compute shader for the current {@link gpuProfile}.
   *
   * @returns The compute node.
   */
  private buildCompute(): TslNode {
    const [su, sv] = this.surface.segments
    const [w, d] = this.surface.size
    const count = this.vertexCount
    const xz = this.surface.orientation === 'xz'
    const heightAt = this.gpuProfile.heightFunction()
    const positions = storage(this.positions, 'vec4', count)
    const normals = storage(this.normals, 'vec4', count)
    return Fn(() => {
      If(instanceIndex.greaterThanEqual(count), () => {
        Return()
      })
      const col = instanceIndex.mod(su + 1)
      const row = instanceIndex.div(su + 1)
      const u = float(col).mul(w / su).sub(w / 2).toVar()
      const v = float(row).mul(d / sv).sub(d / 2).toVar()
      const hg = heightAt(u, v).toVar()
      const p = xz ? vec3(u, hg.x, v) : vec3(u, v, hg.x)
      const n = xz ? normalize(vec3(hg.y.negate(), 1, hg.z.negate())) : normalize(vec3(hg.y.negate(), hg.z.negate(), 1))
      positions.element(instanceIndex).assign(vec4(p, 1))
      normals.element(instanceIndex).assign(vec4(n, 0))
    })().compute(count, [WORKGROUP_SIZE])
  }
}
