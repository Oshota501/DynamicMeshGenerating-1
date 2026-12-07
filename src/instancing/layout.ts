/**
 * CPU side of the instance buffer: validation of the options, the memory layout and writes of
 * single instances.
 *
 * Every field (position, orientation, scale, each state field and each attribute) occupies one
 * `vec4` slot per instance, stored field by field: slot `s` of instance `i` is element
 * `s × count + i` of one `array<vec4<f32>>`. One slot per field keeps CPU writes of single fields
 * exact and lets every shader read a field with one load.
 *
 * @packageDocumentation
 */

import { requireFinite, requireInteger } from '../height-field/profile.js'
import type { DynamicInstancesOptions, InstanceFieldSpecs, InstanceFieldType, InstanceValues } from './types.js'

/** Number of floats in each field type. */
export const FIELD_COMPONENTS: Readonly<Record<InstanceFieldType, number>> = Object.freeze({ float: 1, vec2: 2, vec3: 3, vec4: 4 })

/** Floats per slot. */
export const SLOT_FLOATS = 4

/** Slots of the pose, which every instance has. */
export const POSE_SLOTS = Object.freeze({ position: 0, orientation: 1, scale: 2 })

/** Where one field lives in the instance buffer. */
export interface FieldSlot {
  /** Field name; `position`, `orientation` and `scale` for the pose. */
  readonly name: string
  /** Slot index, `0 … slots - 1`. */
  readonly slot: number
  /** Value type. */
  readonly type: InstanceFieldType
  /** Whether the update shader may change the field (pose and state). */
  readonly writable: boolean
}

/** The memory layout of a set of instances. */
export interface InstanceLayout {
  /** Number of instances. */
  readonly count: number
  /** `vec4` slots per instance. */
  readonly slots: number
  /** The pose slots. */
  readonly pose: readonly FieldSlot[]
  /** State fields by name. */
  readonly state: ReadonlyMap<string, FieldSlot>
  /** Attribute fields by name. */
  readonly attributes: ReadonlyMap<string, FieldSlot>
}

/** Validated instance data ready for upload. */
export interface InstanceData {
  /** The layout. */
  readonly layout: InstanceLayout
  /** Instance buffer contents, `slots × count × 4` floats. */
  readonly data: Float32Array
  /** Instance IDs, or `null` to use the index. */
  readonly ids: Uint32Array | null
}

/**
 * Checks an array of numbers and returns it.
 *
 * @param values - The array from the options.
 * @param lengths - Accepted lengths.
 * @param name - Option name used in error messages.
 * @returns The values.
 * @throws RangeError when the value is not array like, has another length or holds a non-finite number.
 */
function requireNumbers(values: unknown, lengths: readonly number[], name: string): ArrayLike<number> {
  if (typeof values !== 'object' || values === null || typeof (values as ArrayLike<number>).length !== 'number') {
    throw new RangeError(`${name} must be an array or typed array of numbers`)
  }
  const array = values as ArrayLike<number>
  if (!lengths.includes(array.length)) {
    throw new RangeError(`${name} must hold ${lengths.join(' or ')} numbers, got ${array.length}`)
  }
  for (let i = 0; i < array.length; i++) requireFinite(array[i], `${name}[${i}]`)
  return array
}

/**
 * Checks a field declaration.
 *
 * @param spec - The declaration.
 * @param name - Path used in error messages.
 * @returns The value type.
 * @throws RangeError when the declaration is not an object or the type is unknown.
 */
function requireFieldType(spec: unknown, name: string): InstanceFieldType {
  if (typeof spec !== 'object' || spec === null) throw new RangeError(`${name} must be an object with a type`)
  const type = (spec as { type?: unknown }).type
  if (typeof type !== 'string' || !Object.hasOwn(FIELD_COMPONENTS, type)) {
    throw new RangeError(`${name}.type must be 'float', 'vec2', 'vec3' or 'vec4', got ${String(type)}`)
  }
  return type as InstanceFieldType
}

/**
 * Checks a group of field declarations (`attributes` or `state`).
 *
 * @param specs - The declarations, may be undefined.
 * @param name - Option name used in error messages.
 * @returns The names and value types.
 * @throws RangeError when the group is not a plain object or a declaration is invalid.
 */
function fieldEntries(specs: unknown, name: string): [string, InstanceFieldType][] {
  if (specs === undefined) return []
  if (typeof specs !== 'object' || specs === null || Array.isArray(specs)) {
    throw new RangeError(`${name} must be an object of field declarations`)
  }
  return Object.entries(specs as Record<string, unknown>).map(([key, spec]) => {
    return [key, requireFieldType(spec, `${name}.${key}`)]
  })
}

/**
 * Writes the components of a vector into one slot of every instance.
 *
 * @param data - Instance buffer contents.
 * @param count - Number of instances.
 * @param slot - Slot index.
 * @param values - `count × n` numbers, or undefined to keep zeros.
 * @param n - Components per instance.
 */
function fillSlot(data: Float32Array, count: number, slot: number, values: ArrayLike<number> | undefined, n: number): void {
  if (!values) return
  const base = slot * count * SLOT_FLOATS
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < n; c++) data[base + i * SLOT_FLOATS + c] = values[i * n + c] as number
  }
}

/**
 * Normalises a quaternion.
 *
 * @param q - Four finite components.
 * @param name - Path used in error messages.
 * @returns The unit quaternion.
 * @throws RangeError when the quaternion has zero length.
 */
export function normalizeQuaternion(q: readonly number[], name: string): [number, number, number, number] {
  const length = Math.hypot(q[0] as number, q[1] as number, q[2] as number, q[3] as number)
  if (!(length > 0) || !Number.isFinite(length)) throw new RangeError(`${name} must be a non-zero quaternion`)
  return [(q[0] as number) / length, (q[1] as number) / length, (q[2] as number) / length, (q[3] as number) / length]
}

/**
 * Validates the instance count and the field declarations and plans the buffer layout.
 *
 * @param options - Options passed to `DynamicInstances`.
 * @returns The layout.
 * @throws RangeError when the options are not an object, the count is not a positive integer, a
 * field declaration is invalid or `update` is not a function.
 */
export function planInstanceLayout(options: DynamicInstancesOptions<InstanceFieldSpecs, InstanceFieldSpecs>): InstanceLayout {
  if (typeof options !== 'object' || options === null) throw new RangeError('options must be an object')
  const count = requireInteger(options.count, 'count', 1)
  if (count > 0xffffffff) throw new RangeError(`count must be at most 2^32 - 1, got ${count}`)
  if (options.update !== undefined && typeof options.update !== 'function') throw new RangeError('update must be a function')
  const pose: FieldSlot[] = [
    { name: 'position', slot: POSE_SLOTS.position, type: 'vec3', writable: true },
    { name: 'orientation', slot: POSE_SLOTS.orientation, type: 'vec4', writable: true },
    { name: 'scale', slot: POSE_SLOTS.scale, type: 'vec3', writable: true },
  ]
  let slot = pose.length
  const state = new Map<string, FieldSlot>()
  for (const [name, type] of fieldEntries(options.state, 'state')) state.set(name, Object.freeze({ name, slot: slot++, type, writable: true }))
  const attributes = new Map<string, FieldSlot>()
  for (const [name, type] of fieldEntries(options.attributes, 'attributes')) {
    attributes.set(name, Object.freeze({ name, slot: slot++, type, writable: false }))
  }
  return Object.freeze({ count, slots: slot, pose: Object.freeze(pose.map((p) => Object.freeze(p))), state, attributes })
}

/**
 * Validates the initial values and builds the instance buffer contents.
 *
 * @param layout - Layout from {@link planInstanceLayout} for the same options.
 * @param options - Options passed to `DynamicInstances`.
 * @returns The layout, the buffer contents and the IDs.
 * @throws RangeError when an initial value has the wrong length, is not finite, or an orientation is zero.
 */
export function buildInstanceData(
  layout: InstanceLayout,
  options: DynamicInstancesOptions<InstanceFieldSpecs, InstanceFieldSpecs>,
): InstanceData {
  const { count, slots } = layout
  const data = new Float32Array(slots * count * SLOT_FLOATS)

  // Pose.
  if (options.positions !== undefined) fillSlot(data, count, POSE_SLOTS.position, requireNumbers(options.positions, [count * 3], 'positions'), 3)
  const orientations = options.orientations === undefined ? undefined : requireNumbers(options.orientations, [count * 4], 'orientations')
  const orientationBase = POSE_SLOTS.orientation * count * SLOT_FLOATS
  for (let i = 0; i < count; i++) {
    const q = orientations
      ? normalizeQuaternion([orientations[i * 4], orientations[i * 4 + 1], orientations[i * 4 + 2], orientations[i * 4 + 3]] as number[], `orientations[${i}]`)
      : [0, 0, 0, 1]
    data.set(q, orientationBase + i * SLOT_FLOATS)
  }
  const scales = options.scales === undefined ? undefined : requireNumbers(options.scales, [count, count * 3], 'scales')
  const perAxis = scales !== undefined && scales.length === count * 3
  const scaleBase = POSE_SLOTS.scale * count * SLOT_FLOATS
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 3; c++) {
      data[scaleBase + i * SLOT_FLOATS + c] = scales ? (scales[perAxis ? i * 3 + c : i] as number) : 1
    }
  }

  // State and attributes.
  for (const [group, slotsByName] of [
    ['state', layout.state],
    ['attributes', layout.attributes],
  ] as const) {
    for (const [name, values] of Object.entries((options[group] ?? {}) as Record<string, { values?: ArrayLike<number> }>)) {
      const field = slotsByName.get(name) as FieldSlot
      const n = FIELD_COMPONENTS[field.type]
      if (values.values !== undefined) fillSlot(data, count, field.slot, requireNumbers(values.values, [count * n], `${group}.${name}.values`), n)
    }
  }

  // IDs.
  let ids: Uint32Array | null = null
  if (options.ids !== undefined) {
    const checked = requireNumbers(options.ids, [count], 'ids')
    ids = new Uint32Array(count)
    for (let i = 0; i < count; i++) {
      const id = checked[i] as number
      if (!Number.isInteger(id) || id < 0 || id > 0xffffffff) {
        throw new RangeError(`ids[${i}] must be an integer from 0 to 2^32 - 1, got ${id}`)
      }
      ids[i] = id
    }
  }
  return { layout, data, ids }
}

/**
 * Writes new values for some fields of one instance into the CPU copy of the instance buffer.
 *
 * @param data - Instance buffer contents.
 * @param layout - The layout.
 * @param index - Instance index.
 * @param values - New values.
 * @returns The float offsets of the slots written, each `SLOT_FLOATS` long.
 * @throws RangeError when the index, a field name or a value is invalid. Nothing is written then.
 */
export function writeInstance(
  data: Float32Array,
  layout: InstanceLayout,
  index: number,
  values: InstanceValues<InstanceFieldSpecs, InstanceFieldSpecs>,
): number[] {
  requireInteger(index, 'index', 0)
  if (index >= layout.count) throw new RangeError(`index must be less than the instance count ${layout.count}, got ${index}`)
  if (typeof values !== 'object' || values === null) throw new RangeError('values must be an object')
  // Validate everything first, then write, so a bad value leaves the instance unchanged.
  const writes: [slot: number, components: number[]][] = []
  if (values.position !== undefined) {
    writes.push([POSE_SLOTS.position, Array.from(requireNumbers(values.position, [3], 'position'))])
  }
  if (values.orientation !== undefined) {
    writes.push([POSE_SLOTS.orientation, normalizeQuaternion(Array.from(requireNumbers(values.orientation, [4], 'orientation')), 'orientation')])
  }
  if (values.scale !== undefined) {
    const s = typeof values.scale === 'number' ? [requireFinite(values.scale, 'scale')] : Array.from(requireNumbers(values.scale, [3], 'scale'))
    writes.push([POSE_SLOTS.scale, s.length === 1 ? [s[0] as number, s[0] as number, s[0] as number] : s])
  }
  for (const [group, slots] of [
    ['state', layout.state],
    ['attributes', layout.attributes],
  ] as const) {
    const given = values[group] as Record<string, unknown> | undefined
    if (given === undefined) continue
    if (typeof given !== 'object' || given === null) throw new RangeError(`${group} must be an object`)
    for (const [name, value] of Object.entries(given)) {
      if (value === undefined) continue
      const field = slots.get(name)
      if (!field) throw new RangeError(`${group}.${name} is not a declared ${group === 'state' ? 'state' : 'attribute'} field`)
      const n = FIELD_COMPONENTS[field.type]
      const components = n === 1 && typeof value === 'number' ? [requireFinite(value, `${group}.${name}`)] : Array.from(requireNumbers(value, [n], `${group}.${name}`))
      writes.push([field.slot, components])
    }
  }
  const offsets: number[] = []
  for (const [slot, components] of writes) {
    const offset = (slot * layout.count + index) * SLOT_FLOATS
    data.fill(0, offset, offset + SLOT_FLOATS)
    data.set(components, offset)
    offsets.push(offset)
  }
  return offsets
}
