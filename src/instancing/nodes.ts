/**
 * TSL code shared by the update, selection and vertex shaders of instances: reading fields from
 * the instance buffer and applying a pose.
 *
 * @packageDocumentation
 */

import { cross, normalize, uint, vec4 } from 'three/tsl'
import type { TslNode } from '../gpu/index.js'
import type { FieldSlot, InstanceLayout } from './layout.js'
import type { InstanceFieldSpecs, InstanceNodes } from './types.js'

/** The storage nodes and uniforms a shader reads instances from. */
export interface InstanceSources {
  /** The layout. */
  readonly layout: InstanceLayout
  /** Storage node of the instance buffer (`vec4` elements), read-only or read-write. */
  readonly data: TslNode
  /** Storage node of the IDs (`uint` elements), or `null` when the index is the ID. */
  readonly ids: TslNode | null
  /** Time uniform in seconds. */
  readonly time: TslNode
  /** Time step uniform in seconds. */
  readonly delta: TslNode
}

/**
 * Converts an index argument to a `uint` node.
 *
 * @param index - Node or non-negative integer.
 * @returns A `uint` node.
 * @throws RangeError when a number is not a non-negative integer.
 */
export function uintIndex(index: TslNode | number): TslNode {
  if (typeof index === 'number') {
    if (!Number.isInteger(index) || index < 0) throw new RangeError(`index must be a non-negative integer, got ${index}`)
    return uint(index)
  }
  return uint(index)
}

/**
 * Returns the storage element that holds one field of one instance.
 *
 * @param sources - Instance buffer.
 * @param field - The field.
 * @param index - `uint` instance index.
 * @returns The `vec4` element node.
 */
export function fieldElement(sources: InstanceSources, field: FieldSlot, index: TslNode): TslNode {
  const offset = field.slot * sources.layout.count
  return sources.data.element(offset === 0 ? index : index.add(uint(offset)))
}

/**
 * Takes the components of a field from its `vec4` slot.
 *
 * @param element - The `vec4` element or variable.
 * @param field - The field.
 * @returns A node of the field's type.
 */
export function fromSlot(element: TslNode, field: FieldSlot): TslNode {
  switch (field.type) {
    case 'float':
      return element.x
    case 'vec2':
      return element.xy
    case 'vec3':
      return element.xyz
    case 'vec4':
      return element
  }
}

/**
 * Pads a field value to a `vec4` slot.
 *
 * @param value - Node of the field's type.
 * @param field - The field.
 * @returns A `vec4` node.
 */
export function toSlot(value: TslNode, field: FieldSlot): TslNode {
  switch (field.type) {
    case 'float':
      return vec4(value, 0, 0, 0)
    case 'vec2':
      return vec4(value, 0, 0)
    case 'vec3':
      return vec4(value, 0)
    case 'vec4':
      return value
  }
}

/**
 * Builds read-only nodes for one instance.
 *
 * @param sources - Instance buffer.
 * @param index - `uint` instance index.
 * @returns The instance nodes.
 */
export function readInstance<A extends InstanceFieldSpecs, S extends InstanceFieldSpecs>(
  sources: InstanceSources,
  index: TslNode,
): InstanceNodes<A, S> {
  const read = (field: FieldSlot): TslNode => fromSlot(fieldElement(sources, field, index), field)
  const [position, orientation, scale] = sources.layout.pose as [FieldSlot, FieldSlot, FieldSlot]
  const attributes: Record<string, TslNode> = {}
  for (const [name, field] of sources.layout.attributes) attributes[name] = read(field)
  const state: Record<string, TslNode> = {}
  for (const [name, field] of sources.layout.state) state[name] = read(field)
  return Object.freeze({
    index,
    id: sources.ids ? sources.ids.element(index) : index,
    position: read(position),
    orientation: read(orientation),
    scale: read(scale),
    attributes: Object.freeze(attributes),
    state: Object.freeze(state),
    time: sources.time,
    delta: sources.delta,
  }) as unknown as InstanceNodes<A, S>
}

/**
 * Rotates a vector by a unit quaternion: `v + w t + q × t` with `t = 2 (q × v)`.
 *
 * @param v - `vec3` vector.
 * @param q - `vec4` unit quaternion `(x, y, z, w)`.
 * @returns The rotated `vec3`.
 */
export function rotateByQuaternion(v: TslNode, q: TslNode): TslNode {
  const t = cross(q.xyz, v).mul(2)
  return v.add(t.mul(q.w)).add(cross(q.xyz, t))
}

/** The pose of one instance as TSL nodes. */
export interface PoseNodes {
  /** `vec3` position. */
  readonly position: TslNode
  /** `vec4` unit quaternion. */
  readonly orientation: TslNode
  /** `vec3` scale. */
  readonly scale: TslNode
}

/**
 * Applies a pose to a point: scale, then rotate, then translate.
 *
 * @param point - `vec3` point in the geometry's space.
 * @param instance - The instance pose.
 * @returns The `vec3` point in object space.
 */
export function posePoint(point: TslNode, instance: PoseNodes): TslNode {
  return rotateByQuaternion(point.mul(instance.scale), instance.orientation).add(instance.position)
}

/**
 * Applies a pose to a normal: divide by the scale, rotate and normalise.
 *
 * @param normal - `vec3` normal in the geometry's space.
 * @param instance - The instance pose.
 * @returns The unit `vec3` normal in object space.
 */
export function poseNormal(normal: TslNode, instance: PoseNodes): TslNode {
  return normalize(rotateByQuaternion(normal.div(instance.scale), instance.orientation))
}
