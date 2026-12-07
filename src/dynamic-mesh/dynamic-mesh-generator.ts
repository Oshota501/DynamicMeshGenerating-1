/**
 * The `DynamicMeshGenerator` mesh class.
 *
 * @packageDocumentation
 */

import { float } from 'three/tsl'
import { BufferGeometry, Mesh, MeshStandardNodeMaterial, type Node, type WebGPURenderer } from 'three/webgpu'
import { validateBounds, validateSdfNode } from '../field/sdf.js'
import type { SdfNode } from '../field/types.js'
import { requireInteger, requireTuple, validateHeightProfile } from '../height-field/profile.js'
import type { HeightProfile } from '../height-field/types.js'
import { requireWebGPU } from '../gpu/index.js'
import { SdfDriver } from '../sdf-mesh/sdf-driver.js'
import type { SdfMeshOptions } from '../sdf-mesh/types.js'
import type { MeshDriver } from './driver.js'
import { HeightGridDriver, validateGridSurface, type GridSurface } from './height-grid.js'

/** Options for a height field mesh created with `new DynamicMeshGenerator(options)`. */
export interface DynamicMeshGeneratorOptions {
  /** Renderer initialised with `await renderer.init()` on the WebGPU backend. */
  readonly renderer: WebGPURenderer
  /** The fixed grid. Its size and segments cannot change after creation. */
  readonly surface: GridSurface
  /** Waves and optional height map. Replace later with {@link DynamicMeshGenerator.setProfile}. */
  readonly profile: HeightProfile
  /** Colour as an integer from `0x000000` to `0xffffff`. Defaults to `0xffffff`. */
  readonly color?: number
}

/** A TSL float input: a float node, or a finite number that becomes a constant. */
export type FloatNodeInput = Node<'float'> | number

/**
 * TSL nodes that evaluate the height function of a height field mesh at one point of its surface
 * plane. Created by {@link DynamicMeshGenerator.sampleHeight}; use them in any node material or
 * compute shader rendered with the same renderer.
 */
export interface HeightFieldSample {
  /** Height `w` above the surface plane at `(u, v)`, in the mesh's local units. */
  readonly height: Node<'float'>
  /**
   * Partial derivatives `(∂w/∂u, ∂w/∂v)`. Outside the height map the map is clamped to its edge
   * samples, so there only the waves contribute.
   */
  readonly gradient: Node<'vec2'>
  /** Unit normal in the mesh's local space: the same normal the mesh writes to its vertices. */
  readonly normal: Node<'vec3'>
}

/**
 * Turns a {@link FloatNodeInput} into a TSL node.
 *
 * @param value - Node or number.
 * @param name - Argument name used in error messages.
 * @returns The node.
 * @throws RangeError when a number is not finite.
 */
function floatNode(value: FloatNodeInput, name: string): Node<'float'> {
  if (typeof value !== 'number') return value
  if (!Number.isFinite(value)) throw new RangeError(`${name} must be a finite number or a TSL float node, got ${value}`)
  return float(value)
}

/** Marker for the private SDF construction path. */
const SDF_INIT: unique symbol = Symbol('DynamicMeshGenerator.sdf')

/** Private constructor argument used by {@link DynamicMeshGenerator.fromSdf}. */
interface SdfInit {
  /** Marker. */
  readonly [SDF_INIT]: SdfMeshOptions
}

/**
 * Validates a colour integer.
 *
 * @param color - Value from the options, may be undefined.
 * @returns The colour, `0xffffff` when undefined.
 * @throws RangeError when the value is not an integer from `0x000000` to `0xffffff`.
 */
function validateColor(color: number | undefined): number {
  if (color === undefined) return 0xffffff
  const c = requireInteger(color, 'color', 0)
  if (c > 0xffffff) throw new RangeError(`color must be at most 0xffffff, got ${c}`)
  return c
}

/**
 * A three.js `Mesh` whose triangles are produced on the GPU every frame.
 *
 * - `new DynamicMeshGenerator(options)` deforms a fixed grid with a {@link HeightProfile} (seas, walls).
 * - {@link DynamicMeshGenerator.fromSdf} triangulates an {@link SdfNode} whose surface may merge and split.
 *
 * Call {@link tick} once per frame before `renderer.render()`. Each call queues exactly one compute dispatch.
 *
 * @example
 * ```ts
 * await renderer.init()
 * const sea = new DynamicMeshGenerator({
 *   renderer,
 *   surface: { orientation: 'xz', size: [12, 12], segments: [96, 96] },
 *   profile: { waves: [{ amplitude: 0.35, wavelength: 3, direction: [1, 0], speed: 0.8 }] },
 *   color: 0x176b87,
 * })
 * scene.add(sea)
 * renderer.setAnimationLoop((ms) => {
 *   sea.tick(ms / 1000)
 *   renderer.render(scene, camera)
 * })
 * ```
 */
export class DynamicMeshGenerator extends Mesh<BufferGeometry, MeshStandardNodeMaterial> {
  /** Marks instances of this class. */
  readonly isDynamicMeshGenerator = true
  /** The GPU strategy behind this mesh. */
  private readonly driver: MeshDriver
  /** Whether {@link dispose} has been called. */
  private disposed = false

  /**
   * Creates a height field mesh on a fixed grid.
   *
   * @param options - Renderer, grid, height profile and colour.
   * @throws Error when the renderer is not initialised or does not use the WebGPU backend.
   * @throws RangeError when the grid, profile or colour is invalid, or the grid exceeds the device limits.
   */
  constructor(options: DynamicMeshGeneratorOptions)
  /**
   * Internal: creates an SDF mesh. Use {@link DynamicMeshGenerator.fromSdf}.
   *
   * @param init - Private marker object.
   */
  constructor(init: SdfInit)
  /**
   * Implementation shared by both construction paths.
   *
   * @param arg - Public options or the private SDF marker.
   */
  constructor(arg: DynamicMeshGeneratorOptions | SdfInit) {
    const sdf = (arg as SdfInit)[SDF_INIT] as SdfMeshOptions | undefined
    const options = sdf ?? (arg as DynamicMeshGeneratorOptions)
    if (typeof options !== 'object' || options === null) throw new RangeError('options must be an object')
    requireWebGPU(options.renderer)
    const color = validateColor(options.color)
    const geometry = new BufferGeometry()
    const material = new MeshStandardNodeMaterial({ color, roughness: 0.45, metalness: 0 })
    super(geometry, material)
    try {
      if (sdf) {
        const field = validateSdfNode(sdf.field)
        const bounds = validateBounds(sdf.bounds)
        const cells = requireTuple(sdf.cells, 3, 'cells').map((c, i) => requireInteger(c, `cells[${i}]`, 1))
        this.driver = new SdfDriver(sdf.renderer, field, bounds, cells as [number, number, number], geometry, material)
      } else {
        const heightOptions = options as DynamicMeshGeneratorOptions
        const surface = validateGridSurface(heightOptions.surface)
        const profile = validateHeightProfile(heightOptions.profile)
        this.driver = new HeightGridDriver(heightOptions.renderer, surface, profile, geometry, material)
      }
    } catch (error) {
      geometry.dispose()
      material.dispose()
      throw error
    }
  }

  /**
   * Creates a mesh that triangulates the zero surface of a signed distance field every tick.
   * The surface may merge, split, appear or disappear; the GPU decides how many triangles to draw.
   *
   * @param options - Renderer, field, sampling box, cell counts and colour.
   * @returns A new mesh. Add it to a scene and call {@link tick} every frame.
   * @throws Error when the renderer is not initialised or does not use the WebGPU backend.
   * @throws RangeError when an option is invalid or the grid exceeds the device limits.
   */
  static fromSdf(options: SdfMeshOptions): DynamicMeshGenerator {
    return new DynamicMeshGenerator({ [SDF_INIT]: options })
  }

  /**
   * Replaces the waves and height map of a height field mesh. Takes effect on the next {@link tick}.
   * The grid and index buffer are reused; GPU code is rebuilt only when the wave count or map resolution changes.
   *
   * @param profile - The new profile. A validated snapshot is kept, so later edits to the object have no effect.
   * @throws Error when the mesh was created with {@link fromSdf} or has been disposed.
   * @throws RangeError when the profile is invalid.
   */
  setProfile(profile: HeightProfile): void {
    this.assertAlive()
    if (this.driver instanceof SdfDriver) this.driver.setProfile()
    this.driver.setProfile(validateHeightProfile(profile))
  }

  /**
   * Builds TSL nodes that read this height field at a point of its surface plane, so shaders can use
   * the exact heights of the mesh (to place objects on it, colour it by height, ...) without reading
   * anything back to the CPU. The nodes evaluate the same waves, height map and time as the compute
   * shader that moves the vertices, so they agree with the vertex positions up to float rounding.
   *
   * - **Coordinates:** `u` and `v` are the plane coordinates of the mesh's local space: `(x, z)` for
   *   an `xz` surface, whose height runs along local `+y`, and `(x, y)` for an `xy` surface, whose
   *   height runs along local `+z`. The grid covers `±size / 2` around the local origin, but the
   *   function is defined everywhere: the waves continue and the map is clamped to its edge samples.
   *   Convert world coordinates to the mesh's local space first if the mesh is moved, rotated or scaled.
   * - **Time and edits:** the nodes use the time of the latest {@link tick}. A profile passed to
   *   {@link setProfile} reaches them at the next {@link tick}, together with the vertices, so call
   *   `tick()` before rendering anything that uses them, as for the mesh itself.
   * - **Lifetime:** the nodes stay valid until {@link dispose}, and until a {@link tick} applies a
   *   profile with a different number of waves or a different height map resolution. Such a change
   *   rebuilds the GPU code and increases {@link heightFieldVersion}; nodes made before it keep the
   *   values from before the change. Call `sampleHeight()` again and set `material.needsUpdate = true`
   *   on materials that used the old nodes. Changing only numbers (amplitudes, phases, map samples,
   *   {@link patchHeightMap} edits) never requires this.
   *
   * @example
   * ```ts
   * import { mix, positionLocal, smoothstep, vec3 } from 'three/tsl'
   *
   * // Foam on the crests of a sea created with orientation 'xz'.
   * const { height } = sea.sampleHeight(positionLocal.x, positionLocal.z)
   * sea.material.colorNode = mix(vec3(0.05, 0.3, 0.45), vec3(0.9), smoothstep(0.2, 0.35, height))
   * ```
   *
   * @param u - `u` coordinate in the mesh's local space: a TSL float node, or a finite number.
   * @param v - `v` coordinate in the mesh's local space: a TSL float node, or a finite number.
   * @returns Height, gradient and normal nodes at `(u, v)`.
   * @throws Error when the mesh was created with {@link fromSdf} or has been disposed.
   * @throws RangeError when `u` or `v` is a number that is not finite.
   */
  sampleHeight(u: FloatNodeInput, v: FloatNodeInput): HeightFieldSample {
    this.assertAlive()
    if (!(this.driver instanceof HeightGridDriver)) {
      throw new Error('sampleHeight() is only available on height field meshes created with new DynamicMeshGenerator()')
    }
    return this.driver.sample(floatNode(u, 'u'), floatNode(v, 'v'))
  }

  /**
   * Starts at `0` and increases by one each time a {@link tick} applies a profile whose number of waves
   * or height map resolution differs from the previous one. Nodes from {@link sampleHeight} made before
   * an increase must be recreated (see there). Always `0` for meshes created with {@link fromSdf}.
   */
  get heightFieldVersion(): number {
    return this.driver instanceof HeightGridDriver ? this.driver.version : 0
  }

  /**
   * The grid of a height field mesh (a validated, frozen snapshot), or `null` for meshes created
   * with {@link fromSdf}.
   */
  get gridSurface(): GridSurface | null {
    return this.driver instanceof HeightGridDriver ? this.driver.surface : null
  }

  /**
   * The height profile most recently passed to the constructor or {@link setProfile} (a validated,
   * frozen snapshot), or `null` for meshes created with {@link fromSdf}. A profile passed to
   * `setProfile()` is returned at once, before the next {@link tick} uploads it to the GPU.
   * `DynamicMeshCollider.fromMesh()` reads this to compute contacts with the same surface.
   */
  get heightProfile(): HeightProfile | null {
    return this.driver instanceof HeightGridDriver ? this.driver.latestProfile : null
  }

  /**
   * Replaces the shape of an SDF mesh. Takes effect on the next {@link tick}.
   * When only numbers change, the values are uploaded as uniforms; a different node structure rebuilds the shader.
   *
   * @param field - The new tree. A validated snapshot is kept.
   * @throws Error when the mesh is a height field mesh or has been disposed.
   * @throws RangeError when the tree is invalid.
   */
  setField(field: SdfNode): void {
    this.assertAlive()
    if (this.driver instanceof HeightGridDriver) this.driver.setField()
    this.driver.setField(validateSdfNode(field))
  }

  /**
   * Sets the time and queues one compute dispatch that regenerates the mesh. Call once before the
   * first render and then once per frame, before `renderer.render()`.
   *
   * @param timeSeconds - Finite time in seconds.
   * @throws Error when the mesh has been disposed.
   * @throws RangeError when the time is not finite.
   */
  tick(timeSeconds: number): void {
    this.assertAlive()
    if (typeof timeSeconds !== 'number' || !Number.isFinite(timeSeconds)) {
      throw new RangeError(`timeSeconds must be a finite number, got ${String(timeSeconds)}`)
    }
    this.driver.tick(timeSeconds)
  }

  /**
   * Frees the geometry, the material and every GPU buffer owned by this mesh. Safe to call more than once.
   * Removing the mesh from its parent and disposing the renderer are left to the caller.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.driver.dispose()
    this.geometry.dispose()
    this.material.dispose()
  }

  /**
   * Throws if the mesh has been disposed.
   *
   * @throws Error when disposed.
   */
  private assertAlive(): void {
    if (this.disposed) throw new Error('this DynamicMeshGenerator has been disposed')
  }
}
