/**
 * Checks the CPU side of the rain example: URL options, the deterministic drop placement and the
 * scripted merge of two drops.
 */
import { describe, expect, it } from 'vitest'
import { evaluateSdf, type Vec3 } from '../src/index.js'
import { DEFAULT_RAIN, parseRainSettings } from '../examples/src/rain/options.js'
import { CAMERA_Z, HERO_BAND, placeDrops, volumeHalfHeight, volumeHalfWidth } from '../examples/src/rain/volume.js'
import {
  BLEND_GAP,
  CONTACT_TIME,
  FAST_DROP,
  HERO_PAIRS,
  LOOP,
  MERGE_BOUNDS,
  MERGE_CELLS,
  MERGE_TIME,
  MERGED_RADIUS,
  SLOW_DROP,
  mergeField,
  pairState,
  type PairState,
} from '../examples/src/rain/script.js'

/**
 * Distance between two points.
 *
 * @param a - First point.
 * @param b - Second point.
 * @returns The distance.
 */
function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/**
 * Gap between the two drop surfaces of a pair state.
 *
 * @param s - Pair state.
 * @returns Centre distance minus both radii.
 */
function gap(s: PairState): number {
  return distance(s.fast.centre, s.slow.centre) - s.fast.radius - s.slow.radius
}

/** Time at which pair 0 is `local` seconds into its first loop. */
const at = (local: number): number => local - (HERO_PAIRS[0]?.offset ?? 0)

describe('parseRainSettings', () => {
  it('uses the defaults without options', () => {
    expect(parseRainSettings('')).toEqual({ ...DEFAULT_RAIN, warnings: [] })
  })

  it('reads and clamps options', () => {
    expect(parseRainSettings('?drops=500&near=12&wind=0')).toEqual({ drops: 500, nearDistance: 12, wind: 0, warnings: [] })
    const s = parseRainSettings('?drops=-3&near=x&wind=9')
    expect(s).toMatchObject({ drops: 0, nearDistance: DEFAULT_RAIN.nearDistance, wind: 3 })
    expect(s.warnings).toHaveLength(3)
  })
})

describe('placeDrops', () => {
  it('is deterministic and fills the volume in front of the camera', () => {
    const a = placeDrops(2000)
    expect(placeDrops(2000).positions).toEqual(a.positions)
    for (let i = 0; i < a.count; i++) {
      const [x, y, z] = [a.positions[i * 3] as number, a.positions[i * 3 + 1] as number, a.positions[i * 3 + 2] as number]
      const depth = CAMERA_Z - z
      expect(Math.abs(x)).toBeLessThanOrEqual(volumeHalfWidth(depth) + 1e-9)
      expect(Math.abs(y)).toBeLessThanOrEqual(volumeHalfHeight(depth) + 1e-9)
      // No ordinary drop shares the depth of the scripted pairs, so none passes through a merge.
      expect(z < HERO_BAND[0] || z > HERO_BAND[1]).toBe(true)
      const r = a.radii[i] as number
      expect(r).toBeGreaterThan(0)
      expect(a.speeds[i]).toBeGreaterThan(0)
    }
  })

  it('accepts zero drops', () => {
    expect(placeDrops(0).count).toBe(0)
  })
})

describe('scripted merge', () => {
  it('lets the fast drop catch up with the slow one', () => {
    expect(FAST_DROP.speed).toBeGreaterThan(SLOW_DROP.speed * 2)
    let previous = Infinity
    for (let u = 0; u < CONTACT_TIME; u += 0.25) {
      const s = pairState(HERO_PAIRS[0]!, at(u))
      expect(s.phase).toBe('falling')
      expect(s.fast.centre[1]).toBeGreaterThan(s.slow.centre[1])
      expect(gap(s)).toBeLessThan(previous)
      previous = gap(s)
    }
    expect(gap(pairState(HERO_PAIRS[0]!, at(CONTACT_TIME - 1e-9)))).toBeCloseTo(BLEND_GAP, 6)
  })

  it('starts the merge where the falling drops are, with no jump', () => {
    const before = pairState(HERO_PAIRS[0]!, at(CONTACT_TIME - 1e-7))
    const after = pairState(HERO_PAIRS[0]!, at(CONTACT_TIME + 1e-7))
    expect(after.phase).toBe('merging')
    expect(distance(before.fast.centre, after.fast.centre)).toBeLessThan(1e-5)
    expect(distance(before.slow.centre, after.slow.centre)).toBeLessThan(1e-5)
    expect(after.fast.radius).toBeCloseTo(FAST_DROP.radius, 5)
    expect(after.slow.radius).toBeCloseTo(SLOW_DROP.radius, 5)
    // The approach speed carries over, so the lobes do not jolt at the switch.
    expect(after.fast.velocity[1]).toBeCloseTo(-FAST_DROP.speed, 1)
    expect(after.slow.velocity[1]).toBeCloseTo(-SLOW_DROP.speed, 1)
  })

  it('rounds into one drop with the volume of both', () => {
    expect(MERGED_RADIUS).toBeCloseTo(Math.cbrt(FAST_DROP.radius ** 3 + SLOW_DROP.radius ** 3), 12)
    const end = pairState(HERO_PAIRS[0]!, at(CONTACT_TIME + MERGE_TIME - 1e-6))
    expect(end.phase).toBe('merging')
    const field = mergeField(end)
    for (const d of [[1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]] as const) {
      expect(evaluateSdf(field, [d[0] * MERGED_RADIUS, d[1] * MERGED_RADIUS, d[2] * MERGED_RADIUS])).toBeCloseTo(0, 3)
    }
    const merged = pairState(HERO_PAIRS[0]!, at(CONTACT_TIME + MERGE_TIME))
    expect(merged.phase).toBe('merged')
    expect(merged.fast.radius).toBe(MERGED_RADIUS)
    expect(distance(merged.fast.centre, end.centre)).toBeLessThan(1e-3)
  })

  it('keeps every lobe inside the local mesh bounds and the cells small', () => {
    for (let p = 0; p <= 1; p += 0.02) {
      const s = pairState(HERO_PAIRS[0]!, at(CONTACT_TIME + p * MERGE_TIME * 0.999))
      for (const drop of [s.fast, s.slow]) {
        for (let a = 0; a < 3; a++) {
          const c = (drop.centre[a] as number) - (s.centre[a] as number)
          expect(c - drop.radius).toBeGreaterThan(MERGE_BOUNDS.min[a] as number)
          expect(c + drop.radius).toBeLessThan(MERGE_BOUNDS.max[a] as number)
        }
      }
    }
    MERGE_CELLS.forEach((n, a) => expect(((MERGE_BOUNDS.max[a] as number) - (MERGE_BOUNDS.min[a] as number)) / n).toBeLessThanOrEqual(0.0125))
  })

  it('lets the merged drop leave the screen before the loop starts over', () => {
    const last = pairState(HERO_PAIRS[0]!, at(LOOP - 1e-6))
    expect(last.phase).toBe('merged')
    // The camera sees down to about y = -1.4 at the pair's depth.
    expect(last.fast.centre[1] + last.fast.radius).toBeLessThan(-1.6)
    const first = pairState(HERO_PAIRS[0]!, at(LOOP))
    expect(first.phase).toBe('falling')
    expect(first.slow.centre[1] - first.slow.radius).toBeGreaterThan(1.35)
  })

  it('never merges two pairs at once, so one local mesh serves both', () => {
    for (let t = 0; t < LOOP * 2; t += 0.01) {
      const merging = HERO_PAIRS.filter((p) => pairState(p, t).phase === 'merging')
      expect(merging.length).toBeLessThanOrEqual(1)
    }
  })
})
