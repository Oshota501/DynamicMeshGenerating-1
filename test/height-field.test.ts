/**
 * Unit tests for height profile validation, editing and CPU evaluation.
 */
import { describe, expect, it } from 'vitest'
import {
  evaluateHeight,
  heightBound,
  patchHeightMap,
  sampleHeightMap,
  validateHeightProfile,
  type HeightMap,
} from '../src/height-field/index.js'

/** A 3x3 map from the documentation. */
const map: HeightMap = { resolution: [3, 3], origin: [-1, -1], size: [2, 2], samples: [0, 0, 0, 0, 0, 0, 0, 0, 0] }

describe('patchHeightMap', () => {
  it('replaces a rectangle and leaves the input untouched', () => {
    const patched = patchHeightMap(map, { start: [1, 1], size: [1, 1], samples: [0.4] })
    expect(patched.samples).toEqual([0, 0, 0, 0, 0.4, 0, 0, 0, 0])
    expect(map.samples[4]).toBe(0)
    expect(Object.isFrozen(patched.samples)).toBe(true)
  })

  it('uses row major patch samples', () => {
    const patched = patchHeightMap(map, { start: [1, 0], size: [2, 2], samples: [1, 2, 3, 4] })
    expect(patched.samples).toEqual([0, 1, 2, 0, 3, 4, 0, 0, 0])
  })

  it('rejects rectangles outside the map and wrong sample counts', () => {
    expect(() => patchHeightMap(map, { start: [2, 2], size: [2, 1], samples: [1, 2] })).toThrow(RangeError)
    expect(() => patchHeightMap(map, { start: [0, 0], size: [2, 2], samples: [1] })).toThrow(RangeError)
    expect(() => patchHeightMap(map, { start: [0.5, 0], size: [1, 1], samples: [1] })).toThrow(RangeError)
    expect(() => patchHeightMap(map, { start: [0, 0], size: [1, 1], samples: [Number.NaN] })).toThrow(RangeError)
  })
})

describe('validateHeightProfile', () => {
  it('fills the default phase and freezes a snapshot', () => {
    const input = { waves: [{ amplitude: 1, wavelength: 2, direction: [1, 0] as const, speed: 1 }] }
    const profile = validateHeightProfile(input)
    expect(profile.waves[0]?.phase).toBe(0)
    expect(Object.isFrozen(profile.waves)).toBe(true)
  })

  it('rejects invalid values', () => {
    const wave = { amplitude: 1, wavelength: 2, direction: [1, 0] as const, speed: 1 }
    expect(() => validateHeightProfile({ waves: [{ ...wave, wavelength: 0 }] })).toThrow(RangeError)
    expect(() => validateHeightProfile({ waves: [{ ...wave, direction: [1, 1] }] })).toThrow(RangeError)
    expect(() => validateHeightProfile({ waves: [{ ...wave, amplitude: Infinity }] })).toThrow(RangeError)
    expect(() => validateHeightProfile({ waves: [], heightMap: { ...map, resolution: [1, 3] } })).toThrow(RangeError)
    expect(() => validateHeightProfile({ waves: [], heightMap: { ...map, size: [2, -1] } })).toThrow(RangeError)
  })
})

describe('height evaluation', () => {
  it('follows the documented wave formula', () => {
    const profile = validateHeightProfile({
      waves: [{ amplitude: 0.5, wavelength: 4, direction: [0, 1], speed: 2, phase: 0.3 }],
    })
    const u = 0.7
    const v = 1.9
    const t = 0.25
    const expected = 0.5 * Math.sin(((2 * Math.PI) / 4) * (v - 2 * t) + 0.3)
    expect(evaluateHeight(profile, u, v, t)).toBeCloseTo(expected, 12)
  })

  it('interpolates bilinearly and clamps outside the map', () => {
    const m = patchHeightMap(map, { start: [2, 0], size: [1, 3], samples: [1, 1, 1] })
    expect(sampleHeightMap(m, 0.5, 0)).toBeCloseTo(0.5)
    expect(sampleHeightMap(m, 5, 0)).toBeCloseTo(1)
    expect(sampleHeightMap(m, -5, 9)).toBeCloseTo(0)
  })

  it('bounds the absolute height', () => {
    const profile = validateHeightProfile({
      waves: [
        { amplitude: -0.3, wavelength: 1, direction: [1, 0], speed: 0 },
        { amplitude: 0.2, wavelength: 1, direction: [0, 1], speed: 0 },
      ],
      heightMap: patchHeightMap(map, { start: [0, 0], size: [1, 1], samples: [-0.7] }),
    })
    expect(heightBound(profile)).toBeCloseTo(1.2)
  })
})
