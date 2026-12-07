/**
 * The `DynamicInstanceBatch` mesh: one geometry and one material drawn for many instances with a
 * single instanced draw call per render pass.
 *
 * @packageDocumentation
 */

import { Fn, If, Return, atomicAdd, float, instanceIndex, length, normalLocal, positionLocal, storage, uniform, vec3 } from 'three/tsl'
import {
  BufferGeometry,
  Frustum,
  IndirectStorageBufferAttribute,
  Matrix4,
  Mesh,
  Sphere,
  StorageBufferAttribute,
  Vector3,
  Vector4,
  type Camera,
  type NodeMaterial,
} from 'three/webgpu'
import { WORKGROUP_SIZE, type TslNode } from '../gpu/index.js'
import { posePoint, poseNormal, readInstance } from './nodes.js'
import { writeRange, type InstanceStore } from './store.js'
import type {
  InstanceBatchOptions,
  InstanceFieldSpecs,
  InstanceNodes,
  InstanceSelectContext,
  InstanceVertexContext,
  InstanceVertexOutput,
} from './types.js'

/** Indirect draw arguments per batch. Indexed draws read all five, non-indexed draws the first four. */
const ARGS_LENGTH = 5

/** Index of the instance count in the indirect arguments (the same for indexed and non-indexed draws). */
const ARGS_INSTANCE_COUNT = 1

/** A selection predicate with the field types erased, so batches of different instances share one class shape. */
type AnySelect = (context: InstanceSelectContext<InstanceFieldSpecs, InstanceFieldSpecs>) => TslNode

/** Materials currently driven by a live batch. */
const materialOwners = new WeakMap<NodeMaterial, object>()

/** Scratch objects for {@link DynamicInstanceBatch.prepareSelection}. */
const scratch = { matrix: new Matrix4(), inverse: new Matrix4(), frustum: new Frustum(), camera: new Vector3() }

/**
 * Builds a geometry that shares the attributes and the index of another geometry, so a batch can
 * set its own draw arguments without changing the geometry it was given.
 *
 * @param source - The geometry from the options.
 * @returns The wrapper geometry.
 */
function shareGeometry(source: BufferGeometry): BufferGeometry {
  const wrapper = new BufferGeometry()
  wrapper.name = source.name
  if (source.index) wrapper.setIndex(source.index)
  for (const [name, attribute] of Object.entries(source.attributes)) wrapper.setAttribute(name, attribute)
  wrapper.setDrawRange(source.drawRange.start, source.drawRange.count)
  // Instances move on the GPU, so the CPU cannot bound them; batches are never frustum culled.
  wrapper.boundingSphere = new Sphere(new Vector3(), Infinity)
  return wrapper
}

/**
 * Validates the geometry and material of a batch.
 *
 * @param options - Batch options.
 * @throws RangeError when the geometry has no positions, the material is not a node material or is
 * already used by another batch, or a callback is not a function.
 */
function validateBatchOptions(options: InstanceBatchOptions<InstanceFieldSpecs, InstanceFieldSpecs>): void {
  if (typeof options !== 'object' || options === null) throw new RangeError('batch options must be an object')
  const { geometry, material } = options
  if (!geometry || (geometry as { isBufferGeometry?: boolean }).isBufferGeometry !== true) {
    throw new RangeError('geometry must be a BufferGeometry')
  }
  if (!geometry.getAttribute('position')) throw new RangeError('geometry must have a position attribute')
  if (Array.isArray(material) || !material || (material as { isNodeMaterial?: boolean }).isNodeMaterial !== true) {
    throw new RangeError('material must be one node material, such as MeshStandardNodeMaterial')
  }
  if (materialOwners.has(material)) {
    throw new RangeError('material is already used by another DynamicInstanceBatch; pass material.clone()')
  }
  if (options.select !== undefined && typeof options.select !== 'function') throw new RangeError('select must be a function')
  if (options.vertex !== undefined && typeof options.vertex !== 'function') throw new RangeError('vertex must be a function')
}

/**
 * Draws a set of {@link DynamicInstances} with one geometry and one material: every drawn instance
 * shares both, and the batch issues exactly one instanced draw call in each render pass that draws
 * it (the main pass, and each shadow map pass when `castShadow` is set). Create batches with
 * {@link DynamicInstances.createBatch} and add them to a scene like any `Mesh`.
 *
 * - **Which instances:** without a `select` predicate the batch draws every instance. With one, each
 *   {@link DynamicInstances.select} runs the predicate on the GPU and compacts the chosen instance
 *   indices into a list; the draw call then reads its instance count from GPU memory (an indirect
 *   draw), so nothing is read back to the CPU. Use one batch per tree species, level of detail or
 *   material, each with its own predicate.
 * - **Where:** the vertex shader applies each instance's pose (scale, rotation, translation) from
 *   GPU memory, then the optional `vertex` callback. Instance coordinates are in the batch's local
 *   space; move, rotate or scale the batch as a whole with its `Object3D` transform.
 * - **Ownership:** the batch sets `material.positionNode` and restores it on {@link dispose}. It
 *   never disposes the geometry or the material, which may be shared with other objects.
 *
 * Batches are not frustum culled by three.js (`frustumCulled` is `false`) and ignore raycasts,
 * since only the GPU knows where the instances are.
 *
 * @typeParam A - Constant per-instance attributes.
 * @typeParam S - Per-instance state.
 */
export class DynamicInstanceBatch<
  A extends InstanceFieldSpecs = InstanceFieldSpecs,
  S extends InstanceFieldSpecs = InstanceFieldSpecs,
> extends Mesh<BufferGeometry, NodeMaterial> {
  /** Marks instances of this class. */
  readonly isDynamicInstanceBatch = true
  /** The geometry passed in the options. {@link geometry} shares its attributes and index. */
  readonly sourceGeometry: BufferGeometry
  /** Number of instances in the set. three.js reads it as the instance count of direct draws. */
  readonly count: number
  /** Whether the batch chooses its instances with a `select` predicate. */
  readonly selective: boolean
  /** The instance buffers. */
  private readonly store: InstanceStore
  /** Selection predicate, if any. */
  private readonly selectFn: AnySelect | undefined
  /** Chosen instance indices, `uint` per slot, or `null` without selection. */
  private readonly list: StorageBufferAttribute | null
  /** Indirect draw arguments, or `null` without selection. */
  private readonly args: IndirectStorageBufferAttribute | null
  /** Camera position in the batch's local space. */
  private readonly cameraPosition = uniform(new Vector3())
  /** View frustum planes `(normal, constant)` in the batch's local space. */
  private readonly planes = Array.from({ length: 6 }, () => uniform(new Vector4(0, 0, 0, 1)))
  /** Selection compute shader, built on first use. */
  private selectNode: TslNode | null = null
  /** The material's `positionNode` before the batch replaced it. */
  private readonly previousPositionNode: NodeMaterial['positionNode']
  /** Called once from {@link dispose}. */
  private readonly release: (batch: object) => void
  /** Whether {@link dispose} has been called. */
  private disposed = false

  /**
   * Internal: use {@link DynamicInstances.createBatch}.
   *
   * @param store - The instance buffers.
   * @param options - Validated by this constructor.
   * @param release - Unregisters the batch from its instances.
   * @throws RangeError when the options are invalid.
   */
  constructor(store: InstanceStore, options: InstanceBatchOptions<A, S>, release: (batch: object) => void) {
    validateBatchOptions(options as InstanceBatchOptions<InstanceFieldSpecs, InstanceFieldSpecs>)
    const geometry = shareGeometry(options.geometry)
    super(geometry, options.material)
    this.sourceGeometry = options.geometry
    this.store = store
    this.release = release
    this.count = store.layout.count
    this.selectFn = options.select as AnySelect | undefined
    this.selective = options.select !== undefined
    this.frustumCulled = false

    if (this.selective) {
      const count = store.layout.count
      // Until the first selection, draw every instance in index order.
      const identity = new Uint32Array(count)
      for (let i = 0; i < count; i++) identity[i] = i
      this.list = new StorageBufferAttribute(identity, 1)
      const index = geometry.index
      const total = index ? index.count : (geometry.getAttribute('position').count as number)
      const first = Math.min(geometry.drawRange.start, total)
      const elements = Math.max(0, Math.min(geometry.drawRange.count, total - first))
      this.args = new IndirectStorageBufferAttribute(new Uint32Array([elements, count, first, 0, 0]), 1)
      geometry.setIndirect(this.args)
    } else {
      this.list = null
      this.args = null
    }

    const material = options.material
    materialOwners.set(material, this)
    this.previousPositionNode = material.positionNode
    material.positionNode = this.buildPosition(options.vertex, options.geometry.hasAttribute('normal'))
    material.needsUpdate = true
  }

  /** Batches ignore raycasts: instance positions exist only on the GPU. */
  override raycast(): void {}

  /**
   * Internal: prepares the selection for one {@link DynamicInstances.select}. Updates the camera
   * uniforms, resets the GPU instance count and returns the compute shader to dispatch.
   *
   * @param camera - Camera for distances and frustum tests, or `undefined` to keep the previous one.
   * @returns The selection compute node, or `null` for batches without a predicate.
   */
  prepareSelection(camera: Camera | undefined): TslNode | null {
    if (!this.selective || this.disposed) return null
    if (camera) {
      this.updateWorldMatrix(true, false)
      camera.updateWorldMatrix(true, false)
      scratch.inverse.copy(this.matrixWorld).invert()
      camera.getWorldPosition(scratch.camera).applyMatrix4(scratch.inverse)
      ;(this.cameraPosition.value as Vector3).copy(scratch.camera)
      scratch.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.matrixWorld)
      const reversed = (camera as { reversedDepth?: boolean }).reversedDepth === true
      scratch.frustum.setFromProjectionMatrix(scratch.matrix, camera.coordinateSystem, reversed)
      scratch.frustum.planes.forEach((plane, k) => {
        ;(this.planes[k]?.value as Vector4).set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant)
      })
    }
    const args = this.args as IndirectStorageBufferAttribute
    ;(args.array as Uint32Array)[ARGS_INSTANCE_COUNT] = 0
    writeRange(this.store.renderer, args, ARGS_INSTANCE_COUNT, 1)
    this.selectNode ??= this.buildSelect()
    return this.selectNode
  }

  /**
   * Reads back how many instances the latest selection chose, for statistics such as a frame-rate
   * overlay. This copies four bytes from GPU memory and waits for the GPU, so call it now and then,
   * not every frame. Batches without a `select` predicate return {@link count} without reading.
   *
   * @returns The number of instances the batch draws.
   * @throws Error when the batch has been disposed.
   */
  async readInstanceCount(): Promise<number> {
    if (this.disposed) throw new Error('this DynamicInstanceBatch has been disposed')
    if (!this.args) return this.count
    const bytes = await this.store.renderer.getArrayBufferAsync(this.args, null, ARGS_INSTANCE_COUNT * 4, 4)
    return new Uint32Array(bytes)[0] ?? 0
  }

  /**
   * Restores the material's previous `positionNode`, frees the selection buffers and detaches the
   * batch from its instances. Safe to call more than once. Remove the batch from its parent as well;
   * the geometry and the material passed in the options are not disposed.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.release(this)
    materialOwners.delete(this.material)
    this.material.positionNode = this.previousPositionNode
    this.material.needsUpdate = true
    this.selectNode?.dispose?.()
    this.list?.dispose()
    this.args?.dispose()
  }

  /**
   * Builds the material's position node: reads the instance, applies its pose and the vertex
   * callback, and sets the vertex normal.
   *
   * @param vertex - Optional vertex callback.
   * @param hasNormal - Whether the geometry has normals.
   * @returns The position node.
   */
  private buildPosition(vertex: InstanceBatchOptions<A, S>['vertex'], hasNormal: boolean): TslNode {
    const sources = this.store.sources(false)
    const list = this.list ? storage(this.list, 'uint', this.count).toReadOnly() : null
    return Fn(() => {
      const index = (list ? list.element(instanceIndex) : instanceIndex).toVar()
      const read = readInstance<A, S>(sources, index)
      const instance: InstanceNodes<A, S> = Object.freeze({
        ...read,
        position: read.position.toVar(),
        orientation: read.orientation.toVar(),
        scale: read.scale.toVar(),
      })
      // Copies, so callbacks see the geometry values even in code emitted after the assignment below.
      const geometryPosition = positionLocal.toVar()
      const geometryNormal = (hasNormal ? normalLocal : vec3(0, 1, 0)).toVar()
      const context: InstanceVertexContext<A, S> = Object.freeze({
        ...instance,
        geometryPosition,
        geometryNormal,
        objectPosition: posePoint(geometryPosition, instance).toVar(),
        objectNormal: poseNormal(geometryNormal, instance).toVar(),
        toObject: (point: TslNode) => posePoint(point, instance),
        toObjectNormal: (normal: TslNode) => poseNormal(normal, instance),
      })
      const output: InstanceVertexOutput = vertex ? (vertex(context) ?? {}) : {}
      if (hasNormal) normalLocal.assign(output.normal ?? context.objectNormal)
      return output.position ?? context.objectPosition
    })()
  }

  /**
   * Builds the selection compute shader: one invocation per instance evaluates the predicate and
   * appends chosen indices to the list with an atomic counter in the indirect arguments.
   *
   * @returns The compute node.
   */
  private buildSelect(): TslNode {
    const count = this.count
    const sources = this.store.sources(false)
    const list = storage(this.list as StorageBufferAttribute, 'uint', count)
    const counter = storage(this.args as IndirectStorageBufferAttribute, 'uint', ARGS_LENGTH).toAtomic()
    const select = this.selectFn as AnySelect
    const camera = this.cameraPosition
    const planes = this.planes
    return Fn(() => {
      If(instanceIndex.greaterThanEqual(count), () => {
        Return()
      })
      const instance = readInstance<InstanceFieldSpecs, InstanceFieldSpecs>(sources, instanceIndex)
      const position = instance.position.toVar()
      const context: InstanceSelectContext<InstanceFieldSpecs, InstanceFieldSpecs> = Object.freeze({
        ...instance,
        position,
        count,
        cameraPosition: camera,
        distance: length(position.sub(camera)),
        inView: (radius: TslNode | number, center?: TslNode) => {
          const c = center ?? position
          const r = typeof radius === 'number' ? float(radius) : radius
          return planes
            .map((plane) => plane.xyz.dot(c).add(plane.w).greaterThanEqual(r.negate()))
            .reduce((all: TslNode, inside: TslNode) => all.and(inside))
        },
      })
      If(select(context), () => {
        const slot = atomicAdd(counter.element(ARGS_INSTANCE_COUNT), 1).toVar()
        list.element(slot).assign(instanceIndex)
      })
    })().compute(count, [WORKGROUP_SIZE])
  }
}
