/**
 * Unit tests for {@link DynamicMeshCollider} and {@link evaluateHeightDerivatives}.
 */
import { describe, expect, it } from 'vitest'
import { DynamicMeshCollider, type DynamicMeshGenerator, type GridSurface, type HeightProfile } from '../src/index.js'
import { evaluateHeight, evaluateHeightDerivatives, validateHeightProfile } from '../src/height-field/index.js'

/** A 10 x 10 floor. */
const floor: GridSurface = { orientation: 'xz', size: [10, 10], segments: [10, 10] }

/** A single wave travelling along +u. */
const wave: HeightProfile = { waves: [{ amplitude: 0.4, wavelength: 4, direction: [1, 0], speed: 1.5 }] }

/** A mixed profile with two waves and a height map, for derivative checks. */
const mixed = validateHeightProfile({
  waves: [
    { amplitude: 0.3, wavelength: 3, direction: [0.6, 0.8], speed: 0.7, phase: 0.2 },
    { amplitude: -0.1, wavelength: 1.3, direction: [-1, 0], speed: -0.4 },
  ],
  heightMap: { resolution: [3, 3], origin: [-2, -2], size: [4, 4], samples: [0, 0.2, 0.1, 0.3, 0.8, -0.2, 0, 0.1, 0.5] },
})

describe('evaluateHeightDerivatives', () => {
  it('returns the same height as evaluateHeight', () => {
    for (const [u, v, t] of [[0.3, -0.7, 1.1], [3, 3, 0], [-5, 1.2, 2.5]] as const) {
      expect(evaluateHeightDerivatives(mixed, u, v, t).height).toBeCloseTo(evaluateHeight(mixed, u, v, t), 12)
    }
  })

  it('matches central differences inside map cells and outside the map', () => {
    const h = 1e-5
    for (const [u, v, t] of [[0.3, -0.7, 1.1], [-1.4, 0.6, 0.4], [3.5, -3.1, 2]] as const) {
      const d = evaluateHeightDerivatives(mixed, u, v, t)
      const f = (a: number, b: number, c: number): number => evaluateHeight(mixed, a, b, c)
      expect(d.du).toBeCloseTo((f(u + h, v, t) - f(u - h, v, t)) / (2 * h), 5)
      expect(d.dv).toBeCloseTo((f(u, v + h, t) - f(u, v - h, t)) / (2 * h), 5)
      expect(d.dt).toBeCloseTo((f(u, v, t + h) - f(u, v, t - h)) / (2 * h), 5)
    }
  })
})

describe('DynamicMeshCollider on a static plane', () => {
  const plane = new DynamicMeshCollider({ surface: floor, profile: { waves: [] } })

  it('reports a contact with an upward normal and the overlap depth', () => {
    const contact = plane.contactSphere({ center: [1, 0.3, -2], radius: 0.5 }, 0)
    expect(contact).not.toBeNull()
    expect(contact?.point[0]).toBeCloseTo(1, 12)
    expect(contact?.point[1]).toBeCloseTo(0, 12)
    expect(contact?.point[2]).toBeCloseTo(-2, 12)
    expect(contact?.normal.map((x) => x + 0)).toEqual([0, 1, 0])
    expect(contact?.penetration).toBeCloseTo(0.2, 12)
    expect(contact?.surfaceVelocity.map((x) => x + 0)).toEqual([0, 0, 0])
  })

  it('returns null when the sphere is clear of the plane', () => {
    expect(plane.contactSphere({ center: [1, 0.51, -2], radius: 0.5 }, 0)).toBeNull()
    expect(plane.contactSphere({ center: [0, 5, 0], radius: 1 }, 3)).toBeNull()
  })

  it('pushes a sphere whose centre sank below the plane back up', () => {
    const contact = plane.contactSphere({ center: [0, -0.2, 0], radius: 0.5 }, 0)
    expect(contact?.normal[1]).toBeCloseTo(1, 12)
    expect(contact?.penetration).toBeCloseTo(0.7, 12)
  })

  it('ignores contacts outside the grid unless unbounded', () => {
    expect(plane.contactSphere({ center: [5.4, 0.2, 0], radius: 0.5 }, 0)).toBeNull()
    const endless = new DynamicMeshCollider({ surface: floor, profile: { waves: [] }, bounded: false })
    expect(endless.contactSphere({ center: [5.4, 0.2, 0], radius: 0.5 }, 0)?.penetration).toBeCloseTo(0.3, 12)
  })

  it('rejects invalid queries', () => {
    expect(() => plane.contactSphere({ center: [0, 0, Number.NaN], radius: 1 }, 0)).toThrow(RangeError)
    expect(() => plane.contactSphere({ center: [0, 0, 0], radius: 0 }, 0)).toThrow(RangeError)
    expect(() => plane.contactSphere({ center: [0, 0, 0], radius: 1 }, Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })
})

describe('DynamicMeshCollider on a sloped plane', () => {
  it('finds the perpendicular foot of the centre, not the point straight below', () => {
    // height = 0.5 u: a 26.57° slope; normal ∝ (-0.5, 1, 0).
    const slope = new DynamicMeshCollider({
      surface: floor,
      profile: { waves: [], heightMap: { resolution: [2, 2], origin: [-5, -5], size: [10, 10], samples: [-2.5, 2.5, -2.5, 2.5] } },
    })
    const contact = slope.contactSphere({ center: [0, 0.8, 0], radius: 1 }, 0)
    const len = Math.hypot(0.5, 1)
    expect(contact?.normal[0]).toBeCloseTo(-0.5 / len, 10)
    expect(contact?.normal[1]).toBeCloseTo(1 / len, 10)
    expect(contact?.penetration).toBeCloseTo(1 - 0.8 / len, 10)
    expect(contact?.point[1]).toBeCloseTo(0.5 * (contact?.point[0] ?? Number.NaN), 10)
  })
})

describe('DynamicMeshCollider on a travelling wave', () => {
  const collider = new DynamicMeshCollider({ surface: floor, profile: wave })
  const k = (2 * Math.PI) / 4

  it('tilts the normal and moves the surface over time', () => {
    const at = (t: number): ReturnType<typeof collider.contactSphere> =>
      collider.contactSphere({ center: [0, evaluateHeight(validateHeightProfile(wave), 0, 0, t) + 0.25, 0], radius: 0.3 }, t)
    const samples = [0, 0.4, 0.9, 1.6].map(at)
    for (const c of samples) expect(c).not.toBeNull()
    const nx = samples.map((c) => c?.normal[0] ?? Number.NaN)
    const vy = samples.map((c) => c?.surfaceVelocity[1] ?? Number.NaN)
    expect(new Set(nx.map((x) => x.toFixed(4))).size).toBe(4)
    expect(new Set(vy.map((x) => x.toFixed(4))).size).toBe(4)
    for (const c of samples) {
      expect(Math.hypot(...(c?.normal ?? [0, 0, 0]))).toBeCloseTo(1, 12)
      expect(c?.surfaceVelocity[0]).toBe(0)
      expect(c?.surfaceVelocity[2]).toBe(0)
    }
  })

  it('reports the rising speed of a crest that approaches', () => {
    // At t = 0, u = 0 the phase is 0: the surface is at height 0 and rising at A k s as the crest arrives.
    const c = collider.contactSphere({ center: [0, 0.2, 0], radius: 0.3 }, 0)
    expect(c?.surfaceVelocity[1]).toBeCloseTo(-0.4 * k * 1.5 * Math.cos(k * (c?.point[0] ?? 0)), 6)
    // The point on the surface is the closest one: centre - point is parallel to the normal.
    const diff = [0, 1, 2].map((i) => [0, 0.2, 0][i]! - c!.point[i]!)
    const along = diff[0]! * c!.normal[0] + diff[1]! * c!.normal[1] + diff[2]! * c!.normal[2]
    expect(Math.hypot(diff[0]! - along * c!.normal[0], diff[1]! - along * c!.normal[1], diff[2]! - along * c!.normal[2])).toBeLessThan(1e-7)
    expect(c?.penetration).toBeCloseTo(0.3 - along, 10)
  })
})

describe('DynamicMeshCollider transforms', () => {
  it('applies a rotated, translated and scaled matrixWorld', () => {
    // An xy wall rotated so its +Z height axis points along world +X, scaled by 2, moved to (3, 0, 0).
    // Columns: local x -> world -z, local y -> world y, local z -> world x.
    const elements = [0, 0, -2, 0, 0, 2, 0, 0, 2, 0, 0, 0, 3, 0, 0, 1]
    const wall = new DynamicMeshCollider({
      surface: { orientation: 'xy', size: [4, 4], segments: [4, 4] },
      profile: { waves: [] },
      matrixWorld: { elements },
    })
    const contact = wall.contactSphere({ center: [3.5, 1, 0.5], radius: 1 }, 0)
    expect(contact?.normal.map((x) => x + 0)).toEqual([1, 0, 0])
    expect(contact?.penetration).toBeCloseTo(0.5, 12)
    expect(contact?.point).toEqual([3, 1, 0.5])
  })

  it('rejects shear, mirroring and non uniform scale', () => {
    const make = (elements: number[]) => () => new DynamicMeshCollider({ surface: floor, profile: wave, matrixWorld: { elements } })
    expect(make([1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toThrow(RangeError)
    expect(make([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toThrow(RangeError)
    expect(make([1, 0.5, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toThrow(RangeError)
  })

  it('follows a mesh: its latest profile and matrixWorld', () => {
    const mesh = {
      gridSurface: floor,
      heightProfile: validateHeightProfile({ waves: [] }),
      matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    }
    const collider = DynamicMeshCollider.fromMesh(mesh as unknown as DynamicMeshGenerator)
    expect(collider.contactSphere({ center: [0, 0.4, 0], radius: 0.5 }, 0)?.penetration).toBeCloseTo(0.1, 12)
    mesh.matrixWorld = { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1] }
    expect(collider.contactSphere({ center: [0, 0.4, 0], radius: 0.5 }, 0)?.penetration).toBeCloseTo(1.1, 12)
    mesh.heightProfile = validateHeightProfile({ waves: [{ amplitude: 2, wavelength: 1000, direction: [1, 0], speed: 0, phase: Math.PI / 2 }] })
    expect(collider.contactSphere({ center: [0, 0.4, 0], radius: 0.5 }, 0)?.penetration).toBeCloseTo(3.1, 4)
    expect(() => collider.setProfile({ waves: [] })).toThrow(Error)
    expect(() => DynamicMeshCollider.fromMesh({ gridSurface: null } as unknown as DynamicMeshGenerator)).toThrow(Error)
  })
})
