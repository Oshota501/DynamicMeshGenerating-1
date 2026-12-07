/**
 * Unit tests for the CPU side of the instancing module: option validation, the buffer layout and
 * single-instance writes. The GPU side runs in `npm run test:gpu`.
 */
import { describe, expect, it } from 'vitest'
import { buildInstanceData, planInstanceLayout, writeInstance, type InstanceLayout } from '../src/instancing/layout.js'
import type { DynamicInstancesOptions, InstanceFieldSpecs } from '../src/instancing/index.js'
import { DynamicInstances } from '../src/index.js'

/** Options without a renderer; the layout functions never touch it. */
type Options = DynamicInstancesOptions<InstanceFieldSpecs, InstanceFieldSpecs>

/**
 * Plans and builds instance data.
 *
 * @param options - Options without the renderer.
 * @returns The layout and the buffer contents.
 */
function build(options: Omit<Options, 'renderer'>) {
  const full = { renderer: null, ...options } as unknown as Options
  return buildInstanceData(planInstanceLayout(full), full)
}

/**
 * Reads one field of one instance from the buffer contents.
 *
 * @param data - Buffer contents.
 * @param layout - Layout.
 * @param slot - Slot index.
 * @param index - Instance index.
 * @returns The four floats of the slot.
 */
function slotOf(data: Float32Array, layout: InstanceLayout, slot: number, index: number): number[] {
  const offset = (slot * layout.count + index) * 4
  return Array.from(data.subarray(offset, offset + 4))
}

describe('instance layout', () => {
  it('gives the pose, then the state, then the attributes one vec4 slot each', () => {
    const { layout, data, ids } = build({
      count: 3,
      state: { velocity: { type: 'vec3' }, age: { type: 'float' } },
      attributes: { phase: { type: 'float', values: [0.1, 0.2, 0.3] }, tint: { type: 'vec4' } },
    })
    expect(layout.slots).toBe(7)
    expect(layout.pose.map((p) => [p.name, p.slot])).toEqual([
      ['position', 0],
      ['orientation', 1],
      ['scale', 2],
    ])
    expect(layout.state.get('velocity')?.slot).toBe(3)
    expect(layout.state.get('age')?.writable).toBe(true)
    expect(layout.attributes.get('phase')?.slot).toBe(5)
    expect(layout.attributes.get('tint')?.writable).toBe(false)
    expect(data.length).toBe(7 * 3 * 4)
    expect(ids).toBeNull()
    // Defaults: origin, identity rotation, unit scale, zero state.
    expect(slotOf(data, layout, 0, 2)).toEqual([0, 0, 0, 0])
    expect(slotOf(data, layout, 1, 2)).toEqual([0, 0, 0, 1])
    expect(slotOf(data, layout, 2, 2)).toEqual([1, 1, 1, 0])
    expect(slotOf(data, layout, 5, 1)[0]).toBeCloseTo(0.2, 7)
  })

  it('stores positions, normalised orientations, uniform and per-axis scales and IDs', () => {
    const { layout, data, ids } = build({
      count: 2,
      ids: [7, 4294967295],
      positions: [1, 2, 3, 4, 5, 6],
      orientations: [0, 0, 0, 2, 0, 3, 0, 0],
      scales: [1, 2, 3, 4, 5, 6],
    })
    expect(slotOf(data, layout, 0, 1).slice(0, 3)).toEqual([4, 5, 6])
    expect(slotOf(data, layout, 1, 0)).toEqual([0, 0, 0, 1])
    expect(slotOf(data, layout, 1, 1)).toEqual([0, 1, 0, 0])
    expect(slotOf(data, layout, 2, 1).slice(0, 3)).toEqual([4, 5, 6])
    expect(Array.from(ids ?? [])).toEqual([7, 4294967295])
    const uniform = build({ count: 2, scales: [2, 3] })
    expect(slotOf(uniform.data, uniform.layout, 2, 1).slice(0, 3)).toEqual([3, 3, 3])
  })

  it('rejects invalid options with RangeError', () => {
    const bad: [string, Omit<Options, 'renderer'>][] = [
      ['count 0', { count: 0 }],
      ['fractional count', { count: 1.5 }],
      ['positions too short', { count: 2, positions: [0, 0, 0] }],
      ['NaN position', { count: 1, positions: [0, Number.NaN, 0] }],
      ['zero quaternion', { count: 1, orientations: [0, 0, 0, 0] }],
      ['scale of 2 numbers', { count: 1, scales: [1, 2] }],
      ['unknown field type', { count: 1, state: { v: { type: 'mat3' as never } } }],
      ['wrong value count', { count: 2, attributes: { a: { type: 'vec2', values: [1, 2, 3] } } }],
      ['negative ID', { count: 1, ids: [-1] }],
      ['fractional ID', { count: 1, ids: [0.5] }],
      ['update not a function', { count: 1, update: 3 as never }],
    ]
    for (const [name, options] of bad) {
      expect(() => build(options), name).toThrow(RangeError)
    }
  })
})

describe('writeInstance', () => {
  const { layout, data } = build({
    count: 4,
    state: { velocity: { type: 'vec3' } },
    attributes: { phase: { type: 'float' } },
  })

  it('writes only the given slots of one instance and reports their offsets', () => {
    const before = data.slice()
    const offsets = writeInstance(data, layout, 2, {
      position: [1, 2, 3],
      scale: 0.5,
      state: { velocity: [0, -1, 0] },
      attributes: { phase: 1.25 },
    })
    expect(offsets).toEqual([(0 * 4 + 2) * 4, (2 * 4 + 2) * 4, (3 * 4 + 2) * 4, (4 * 4 + 2) * 4])
    expect(slotOf(data, layout, 0, 2)).toEqual([1, 2, 3, 0])
    expect(slotOf(data, layout, 2, 2)).toEqual([0.5, 0.5, 0.5, 0])
    expect(slotOf(data, layout, 3, 2)).toEqual([0, -1, 0, 0])
    expect(slotOf(data, layout, 4, 2)).toEqual([1.25, 0, 0, 0])
    // Other instances and the orientation are untouched.
    const changed = new Set(offsets.flatMap((o) => [o, o + 1, o + 2, o + 3]))
    for (let i = 0; i < data.length; i++) if (!changed.has(i)) expect(data[i]).toBe(before[i])
  })

  it('normalises orientations', () => {
    writeInstance(data, layout, 1, { orientation: [0, 0, 5, 0] })
    expect(slotOf(data, layout, 1, 1)).toEqual([0, 0, 1, 0])
  })

  it('rejects bad input without writing anything', () => {
    const before = data.slice()
    expect(() => writeInstance(data, layout, 4, { position: [0, 0, 0] })).toThrow(RangeError)
    expect(() => writeInstance(data, layout, 0, { position: [0, 0, 0], state: { speed: 1 } as never })).toThrow(RangeError)
    expect(() => writeInstance(data, layout, 0, { position: [9, 9, 9], state: { velocity: [1, 2] } })).toThrow(RangeError)
    expect(() => writeInstance(data, layout, 0, { attributes: { phase: Number.POSITIVE_INFINITY } })).toThrow(RangeError)
    expect(Array.from(data)).toEqual(Array.from(before))
  })
})

describe('DynamicInstances', () => {
  it('requires an initialised WebGPU renderer', () => {
    expect(() => new DynamicInstances({ renderer: {} as never, count: 1 })).toThrow(Error)
    expect(() => new DynamicInstances(null as never)).toThrow(RangeError)
  })
})
