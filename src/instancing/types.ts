/**
 * Public types of the GPU instancing module: per-instance fields, construction options and the
 * TSL contexts passed to update, selection and vertex callbacks.
 *
 * @packageDocumentation
 */

import type { BufferGeometry, Node, NodeMaterial, WebGPURenderer } from 'three/webgpu'
import type { Quaternion, Vec3 } from '../field/types.js'
import type { FloatNodeInput } from '../dynamic-mesh/dynamic-mesh-generator.js'

/** Value type of a per-instance field: one to four 32 bit floats. */
export type InstanceFieldType = 'float' | 'vec2' | 'vec3' | 'vec4'

/**
 * Declares one per-instance field.
 *
 * @typeParam T - The value type.
 */
export interface InstanceFieldSpec<T extends InstanceFieldType = InstanceFieldType> {
  /** Value type: `float`, `vec2`, `vec3` or `vec4`. */
  readonly type: T
  /**
   * Initial values, instance by instance: `count × n` finite numbers where `n` is 1, 2, 3 or 4 for
   * `float`, `vec2`, `vec3` and `vec4`. Instance `i` uses entries `i × n` to `i × n + n - 1`.
   * Defaults to zeros.
   */
  readonly values?: ArrayLike<number>
}

/** Named per-instance fields, such as `{ phase: { type: 'float', values } }`. */
export type InstanceFieldSpecs = Readonly<Record<string, InstanceFieldSpec>>

/**
 * The TSL nodes of a set of fields, by name: a `float` field becomes a `Node<'float'>`, a `vec3`
 * field a `Node<'vec3'>`, and so on.
 *
 * @typeParam F - The field declarations.
 */
export type InstanceFieldNodes<F extends InstanceFieldSpecs> = { readonly [K in keyof F]: Node<F[K]['type']> }

/**
 * The CPU value of one field: a number for `float`, an array of 2, 3 or 4 numbers for vectors, and
 * either when the type is not known statically.
 *
 * @typeParam T - The value type.
 */
export type InstanceFieldValue<T extends InstanceFieldType> = [T] extends ['float']
  ? number
  : [T] extends ['vec2' | 'vec3' | 'vec4']
    ? readonly number[]
    : number | readonly number[]

/**
 * CPU values for some fields of one instance, by name.
 *
 * @typeParam F - The field declarations.
 */
export type InstanceFieldValues<F extends InstanceFieldSpecs> = { readonly [K in keyof F]?: InstanceFieldValue<F[K]['type']> }

/**
 * Options for {@link DynamicInstances}.
 *
 * Every instance has an ID, a pose (position, orientation, scale), optional constant
 * {@link attributes} and optional {@link state}. The pose and the state live in GPU memory and the
 * {@link update} shader may change them; the changes carry over to the next frame and are drawn
 * without reading anything back to the CPU.
 *
 * @typeParam A - Constant per-instance attributes.
 * @typeParam S - Per-instance state written by the update shader.
 */
export interface DynamicInstancesOptions<A extends InstanceFieldSpecs, S extends InstanceFieldSpecs> {
  /** Renderer initialised with `await renderer.init()` on the WebGPU backend. */
  readonly renderer: WebGPURenderer
  /** Number of instances, a positive integer. Fixed for the lifetime of the object. */
  readonly count: number
  /**
   * Instance IDs, one unsigned 32 bit integer per instance. Defaults to the instance index
   * `0 … count - 1`. IDs need not be unique or dense: use them to derive per-instance variation
   * (hashes, phases) that stays the same when instances are reordered.
   */
  readonly ids?: ArrayLike<number>
  /** Initial positions, `count × 3` numbers (`x, y, z` per instance) in the batches' local space. Defaults to the origin. */
  readonly positions?: ArrayLike<number>
  /**
   * Initial orientations as unit quaternions, `count × 4` numbers (`x, y, z, w` per instance).
   * Quaternions are normalised; a zero quaternion is an error. Defaults to the identity.
   */
  readonly orientations?: ArrayLike<number>
  /**
   * Initial scales: `count` numbers for uniform scales, or `count × 3` numbers for per-axis scales.
   * Defaults to `1`. A zero scale collapses the instance, which then draws nothing visible.
   */
  readonly scales?: ArrayLike<number>
  /**
   * Constant per-instance values such as a sway phase or a colour. Read them in the update,
   * selection and vertex callbacks; change them from the CPU with {@link DynamicInstances.setInstance}.
   */
  readonly attributes?: A
  /**
   * Per-instance values that the {@link update} shader may change, such as a velocity. They keep
   * their values from one {@link DynamicInstances.update} to the next.
   */
  readonly state?: S
  /**
   * Builds the update shader: a TSL function that runs once per instance in a compute shader on
   * every {@link DynamicInstances.update}. Assign to `position`, `orientation`, `scale` and the
   * fields of `state` to change them; every instance runs the same code, so derive differences
   * from `id`, `index` and the attributes. Do not call TSL `Return()`: the changes are written
   * back after the function. Omit for instances that never move.
   */
  readonly update?: (context: InstanceUpdateContext<A, S>) => void
}

/**
 * Read-only TSL nodes describing one instance.
 *
 * @typeParam A - Constant per-instance attributes.
 * @typeParam S - Per-instance state.
 */
export interface InstanceNodes<A extends InstanceFieldSpecs, S extends InstanceFieldSpecs> {
  /** Index of the instance, `0 … count - 1`. */
  readonly index: Node<'uint'>
  /** ID of the instance from {@link DynamicInstancesOptions.ids}, or the index when no IDs were given. */
  readonly id: Node<'uint'>
  /** Position in the batches' local space. */
  readonly position: Node<'vec3'>
  /** Orientation as a unit quaternion `(x, y, z, w)`. */
  readonly orientation: Node<'vec4'>
  /** Scale along the instance's local axes. */
  readonly scale: Node<'vec3'>
  /** Constant attributes by name. */
  readonly attributes: InstanceFieldNodes<A>
  /** State by name, as written by the latest update. */
  readonly state: InstanceFieldNodes<S>
  /** Time in seconds passed to the latest {@link DynamicInstances.update}. */
  readonly time: Node<'float'>
  /** Seconds between the latest two updates; `0` after construction and {@link DynamicInstances.reset}. */
  readonly delta: Node<'float'>
}

/**
 * The context of the update shader. `position`, `orientation`, `scale` and the fields of `state`
 * are local variables loaded from GPU memory before the callback and stored back after it:
 * assign to them with `.assign()`, `.addAssign()` and the other TSL assignment methods.
 *
 * @typeParam A - Constant per-instance attributes.
 * @typeParam S - Per-instance state.
 */
export interface InstanceUpdateContext<A extends InstanceFieldSpecs, S extends InstanceFieldSpecs> extends InstanceNodes<A, S> {
  /** Number of instances (a JavaScript constant, also baked into the shader). */
  readonly count: number
  /**
   * Reads another instance from the same buffer, for interactions between instances. Within one
   * update, other instances run in parallel, so the values may come from before or after their own
   * update in this pass.
   *
   * @param index - Index of the instance to read, `0 … count - 1`.
   * @returns Read-only nodes of that instance.
   */
  readonly read: (index: Node<'uint'> | Node<'int'> | number) => InstanceNodes<A, S>
}

/**
 * The context of a batch's selection predicate, which runs once per instance in a compute shader on
 * every {@link DynamicInstances.select}. Coordinates are in the batch's local space.
 *
 * @typeParam A - Constant per-instance attributes.
 * @typeParam S - Per-instance state.
 */
export interface InstanceSelectContext<A extends InstanceFieldSpecs, S extends InstanceFieldSpecs> extends InstanceNodes<A, S> {
  /** Number of instances. */
  readonly count: number
  /** Camera position passed to the latest {@link DynamicInstances.select}, in the batch's local space. */
  readonly cameraPosition: Node<'vec3'>
  /** Distance from {@link cameraPosition} to the instance position, in the batch's local units. */
  readonly distance: Node<'float'>
  /**
   * Tests whether a sphere intersects the camera's view frustum.
   *
   * @param radius - Sphere radius in the batch's local units; cover the whole instance, including any vertex animation.
   * @param center - Sphere centre in the batch's local space. Defaults to the instance position.
   * @returns `true` when the sphere is at least partly inside the frustum (always `true` before a camera is given).
   */
  readonly inView: (radius: FloatNodeInput, center?: Node<'vec3'>) => Node<'bool'>
}

/**
 * The context of a batch's vertex callback, which runs in the vertex shader once per vertex of every
 * drawn instance. "Object space" is the local space of the batch mesh, where instance positions live.
 *
 * @typeParam A - Constant per-instance attributes.
 * @typeParam S - Per-instance state.
 */
export interface InstanceVertexContext<A extends InstanceFieldSpecs, S extends InstanceFieldSpecs> extends InstanceNodes<A, S> {
  /** The vertex position of the shared geometry, before the instance pose. */
  readonly geometryPosition: Node<'vec3'>
  /** The vertex normal of the shared geometry, before the instance pose (`(0, 1, 0)` when the geometry has none). */
  readonly geometryNormal: Node<'vec3'>
  /** {@link geometryPosition} with the instance pose applied: scaled, rotated and moved, in object space. */
  readonly objectPosition: Node<'vec3'>
  /** {@link geometryNormal} with the instance pose applied, in object space, unit length. */
  readonly objectNormal: Node<'vec3'>
  /**
   * Applies the instance pose to a point given in the geometry's space.
   *
   * @param point - A point in the geometry's space.
   * @returns The point in object space.
   */
  readonly toObject: (point: Node<'vec3'>) => Node<'vec3'>
  /**
   * Applies the instance pose to a normal given in the geometry's space (rotation and inverse scale).
   *
   * @param normal - A normal in the geometry's space.
   * @returns The unit normal in object space.
   */
  readonly toObjectNormal: (normal: Node<'vec3'>) => Node<'vec3'>
}

/** What a vertex callback returns. Omitted entries keep the posed geometry values. */
export interface InstanceVertexOutput {
  /** Final vertex position in object space. Defaults to {@link InstanceVertexContext.objectPosition}. */
  readonly position?: Node<'vec3'>
  /** Final vertex normal in object space. Defaults to {@link InstanceVertexContext.objectNormal}. Ignored when the geometry has no normals. */
  readonly normal?: Node<'vec3'>
}

/**
 * Options for {@link DynamicInstances.createBatch}.
 *
 * @typeParam A - Constant per-instance attributes.
 * @typeParam S - Per-instance state.
 */
export interface InstanceBatchOptions<A extends InstanceFieldSpecs, S extends InstanceFieldSpecs> {
  /**
   * Geometry shared by every instance of the batch. Its attributes and index are shared, not copied,
   * so the same geometry can serve several batches and ordinary meshes. Geometry groups and morph
   * targets are not supported. The batch never disposes it.
   */
  readonly geometry: BufferGeometry
  /**
   * Node material shared by every instance of the batch. The batch sets its `positionNode` to apply
   * the instance poses, so one material object can belong to only one live batch: pass
   * `material.clone()` to draw several batches with the same look. The batch never disposes it.
   */
  readonly material: NodeMaterial
  /**
   * Chooses which instances this batch draws, for levels of detail, culling or splitting one set of
   * instances into kinds that use different geometry. Runs on the GPU on every
   * {@link DynamicInstances.select}; the batch then draws the chosen instances with one indirect
   * draw call. Omit to draw every instance.
   */
  readonly select?: (context: InstanceSelectContext<A, S>) => Node<'bool'>
  /**
   * Changes vertices per instance in the vertex shader, for example to bend a tree in the wind from
   * the time and a per-instance phase. Runs in every render pass that draws the batch, including
   * shadow passes, so shadows follow the animation.
   */
  readonly vertex?: (context: InstanceVertexContext<A, S>) => InstanceVertexOutput
}

/**
 * New values for some fields of one instance, for {@link DynamicInstances.setInstance}.
 *
 * @typeParam A - Constant per-instance attributes.
 * @typeParam S - Per-instance state.
 */
export interface InstanceValues<A extends InstanceFieldSpecs, S extends InstanceFieldSpecs> {
  /** New position. */
  readonly position?: Vec3
  /** New orientation; normalised. */
  readonly orientation?: Quaternion
  /** New uniform scale, or per-axis scale. */
  readonly scale?: number | Vec3
  /** New attribute values by name. */
  readonly attributes?: InstanceFieldValues<A>
  /** New state values by name. */
  readonly state?: InstanceFieldValues<S>
}
