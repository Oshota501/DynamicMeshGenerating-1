/**
 * Checks the CPU side of the aurora fjord example: URL options, the light bake, the height maps
 * handed to the library, the seamless wave meshes, the aurora curtains and the boulder field.
 */
import { describe, expect, it } from 'vitest'
import { evaluateHeight, evaluateSdf, validateHeightProfile, validateSdfNode } from '../src/index.js'
import { FAR_CURTAIN, MAIN_CURTAIN, spline } from '../examples/src/aurora-fjord/aurora.js'
import { bakeLight, sampleFootprint, sampleGrid, toHeightMap, type HeightGrid } from '../examples/src/aurora-fjord/bake.js'
import { FJORD_WAVES, NEAR_WATER, wavesAt } from '../examples/src/aurora-fjord/fjord.js'
import { MOUNTAIN_FOOTPRINT, farShore, mountainHeight } from '../examples/src/aurora-fjord/mountains.js'
import { DEFAULT_AURORA, parseAuroraSettings } from '../examples/src/aurora-fjord/options.js'
import { BOULDERS, ROCK_BOUNDS, ROCK_CELLS, boulderField } from '../examples/src/aurora-fjord/rocks.js'
import { BANK_FOOTPRINT, ISLET_FOOTPRINT, bankEdge, bankHeight, isletHeight } from '../examples/src/aurora-fjord/shore.js'
import { CABINS } from '../examples/src/aurora-fjord/cabins.js'

describe('parseAuroraSettings', () => {
  it('uses the defaults without options', () => {
    expect(parseAuroraSettings('')).toEqual({ ...DEFAULT_AURORA, warnings: [] })
  })

  it('reads every option', () => {
    expect(parseAuroraSettings('?aurora=2&bloom=0&exposure=1.5')).toEqual({ aurora: 2, bloom: 0, exposure: 1.5, warnings: [] })
  })

  it('clamps or ignores invalid values with a warning', () => {
    const s = parseAuroraSettings('?aurora=9&bloom=abc&exposure=0')
    expect(s).toMatchObject({ aurora: 3, bloom: 1, exposure: 0.25 })
    expect(s.warnings).toHaveLength(3)
  })
})

describe('bakeLight', () => {
  /** A flat plain with a 20 m wall along x = 0, sampled every metre. */
  const wall: HeightGrid = (() => {
    const columns = 121
    const rows = 41
    const heights = new Float32Array(columns * rows)
    for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) heights[j * columns + i] = Math.abs(i - 60) < 2 ? 20 : 0
    return { columns, rows, x0: -60, z0: -20, spacing: 1, heights }
  })()
  const light = { x: 0.8, y: 0.6, z: 0 }
  const bake = bakeLight(wall, { light, stride: 1, shadowRange: 60, skyRange: 30, curvatureRadius: 2, curvatureScale: 1 })
  /** Reads one channel at a world point (nearest texel). */
  const at = (x: number, z: number, channel: number) => {
    const i = Math.round((x - bake.origin[0]) / (bake.extent[0] / bake.width) - 0.5)
    const j = Math.round((z - bake.origin[1]) / (bake.extent[1] / bake.height) - 0.5)
    return bake.data[(j * bake.width + i) * 4 + channel]! / 255
  }

  it('casts a shadow away from the light, as long as the wall is tall', () => {
    // The light rises 0.75 m per metre, so the 20 m wall shades about 26 m behind it.
    expect(at(-10, 0, 0)).toBe(0)
    expect(at(-20, 0, 0)).toBe(0)
    expect(at(-40, 0, 0)).toBe(1)
    expect(at(20, 0, 0)).toBe(1)
  })

  it('sees less sky next to the wall than on the open plain', () => {
    expect(at(-5, 0, 1)).toBeLessThan(0.85)
    expect(at(-50, 0, 1)).toBeGreaterThan(0.95)
  })

  it('marks the crest as convex and the flat ground as flat', () => {
    expect(at(0, 0, 2)).toBeLessThan(0.3)
    expect(at(-40, 0, 2)).toBeCloseTo(0.5, 1)
  })

  it('rejects a light below the horizon', () => {
    expect(() => bakeLight(wall, { light: { x: 1, y: -0.1, z: 0 }, shadowRange: 10, skyRange: 10, curvatureRadius: 1, curvatureScale: 1 })).toThrow(RangeError)
  })
})

describe('height maps handed to the library', () => {
  it('put every vertex of the mountains on the height function', () => {
    const footprint = { x: 100, z: -4000, size: [400, 300] as const, segments: [40, 30] as const }
    const grid = sampleFootprint(footprint, mountainHeight)
    const profile = validateHeightProfile({ waves: [], heightMap: toHeightMap(grid, footprint) })
    for (const [i, j] of [[0, 0], [17, 9], [40, 30], [23, 14]] as const) {
      const u = -200 + i * 10
      const v = -150 + j * 10
      // At a vertex the map is the average of four samples half a cell around it.
      const expected = (mountainHeight(100 + u - 5, -4000 + v - 5) + mountainHeight(100 + u + 5, -4000 + v - 5) +
        mountainHeight(100 + u - 5, -4000 + v + 5) + mountainHeight(100 + u + 5, -4000 + v + 5)) / 4
      expect(evaluateHeight(profile, u, v, 0)).toBeCloseTo(expected, 3)
      expect(sampleGrid(grid, 100 + u, -4000 + v)).toBeCloseTo(expected, 3)
    }
  })

  it('uses square cells', () => {
    for (const f of [MOUNTAIN_FOOTPRINT, BANK_FOOTPRINT, ISLET_FOOTPRINT]) {
      expect(f.size[0] / f.segments[0]).toBeCloseTo(f.size[1] / f.segments[1], 9)
    }
    expect(() => sampleFootprint({ x: 0, z: 0, size: [10, 10], segments: [10, 20] }, () => 0)).toThrow(RangeError)
  })

  it('join the bank mesh and the islet mesh along one edge', () => {
    expect(BANK_FOOTPRINT.z - BANK_FOOTPRINT.size[1] / 2).toBe(ISLET_FOOTPRINT.z + ISLET_FOOTPRINT.size[1] / 2)
  })
})

describe('the landscape', () => {
  it('puts the viewer on the bank, above the snow', () => {
    expect(bankHeight(0, 4)).toBeGreaterThan(1)
    expect(bankHeight(0, 4)).toBeLessThan(4)
    expect(bankEdge(4)).toBeGreaterThan(0)
  })

  it('leaves open water in front of the viewer and a high peak across the fjord', () => {
    expect(bankHeight(0, -20)).toBeLessThan(0)
    expect(isletHeight(0, -60)).toBeLessThan(0)
    expect(mountainHeight(0, -1500)).toBeLessThan(0)
    expect(farShore(0)).toBeLessThan(-1500)
    let summit = 0
    for (let x = -1400; x <= -200; x += 20) for (let z = -3200; z <= -2200; z += 20) summit = Math.max(summit, mountainHeight(x, z))
    expect(summit).toBeGreaterThan(800)
    expect(summit).toBeLessThan(1300)
  })

  it('stands every cabin at the water line of its islet', () => {
    /** Highest rock under a strip across the cabin, from -1 (back wall) to 1 (front gable). */
    const rock = (c: (typeof CABINS)[number], k: number) => {
      let top = -Infinity
      for (let s = -1; s <= 1; s += 0.25) {
        const x = c.x + Math.sin(c.turn) * c.depth / 2 * k + Math.cos(c.turn) * c.width / 2 * s
        const z = c.z + Math.cos(c.turn) * c.depth / 2 * k - Math.sin(c.turn) * c.width / 2 * s
        top = Math.max(top, isletHeight(x, z))
      }
      return top
    }
    for (const cabin of CABINS) {
      // The back wall rests on rock below the floor; the front gable stands over the water on stilts.
      expect(rock(cabin, -1)).toBeGreaterThan(1.5)
      expect(rock(cabin, -1)).toBeLessThan(cabin.floor)
      expect(rock(cabin, 1)).toBeLessThan(0)
    }
  })
})

describe('fjord waves', () => {
  it('give both wave meshes the same surface in world space', () => {
    const near = validateHeightProfile({ waves: wavesAt(FJORD_WAVES, -30, -70) })
    const far = validateHeightProfile({ waves: wavesAt(FJORD_WAVES, 0, -1480) })
    for (const [x, z, t] of [[-130, -150, 0], [12.5, -3, 4.2], [70, 10, 17.9]] as const) {
      expect(evaluateHeight(near, x + 30, z + 70, t)).toBeCloseTo(evaluateHeight(far, x, z + 1480, t), 5)
    }
    expect(NEAR_WATER[0]).toBeLessThan(NEAR_WATER[2])
  })

  it('travel at the deep water speed for their wavelength', () => {
    for (const wave of FJORD_WAVES) expect(wave.speed).toBeCloseTo(Math.sqrt(9.81 * wave.wavelength / (2 * Math.PI)), 1)
  })
})

describe('aurora curtains', () => {
  it('have valid fold profiles', () => {
    for (const spec of [MAIN_CURTAIN, FAR_CURTAIN]) expect(() => validateHeightProfile({ waves: spec.folds })).not.toThrow()
  })

  it('arc toward the viewer and stay beyond the mountains', () => {
    const near = Math.max(...Array.from({ length: 61 }, (_, i) => MAIN_CURTAIN.arc(-30000 + i * 1000)))
    expect(MAIN_CURTAIN.center[1] + near).toBeLessThan(-15000)
    expect(MAIN_CURTAIN.center[1] + MAIN_CURTAIN.arc(-60000)).toBeLessThan(MAIN_CURTAIN.center[1] + near - 20000)
  })

  it('interpolate their arcs through the control points', () => {
    const points = [[0, 1], [10, 3], [20, -2], [30, 0]] as const
    for (const [u, value] of points) expect(spline(points, u)).toBeCloseTo(value, 9)
    expect(spline(points, -5)).toBe(1)
    expect(spline(points, 35)).toBe(0)
  })
})

describe('boulders', () => {
  const field = validateSdfNode(boulderField())

  it('are solid at every centre and open at the viewer', () => {
    for (const b of BOULDERS) expect(evaluateSdf(field, b.at)).toBeLessThan(0)
    expect(evaluateSdf(field, [0, 5.2, 4])).toBeGreaterThan(5)
  })

  it('fit inside the sampled box, so the surface is closed above the water', () => {
    const { min, max } = ROCK_BOUNDS
    // Every sample on the top and side faces of the box lies outside the rocks. The bottom face
    // is under water, where an open surface is never seen.
    for (let a = min[0]; a <= max[0] + 1e-9; a += 0.2) {
      for (let c = min[2]; c <= max[2] + 1e-9; c += 0.2) expect(evaluateSdf(field, [a, max[1], c])).toBeGreaterThan(0)
    }
    for (let y = 0; y <= max[1] + 1e-9; y += 0.2) {
      for (let a = min[0]; a <= max[0] + 1e-9; a += 0.2) {
        expect(evaluateSdf(field, [a, y, min[2]])).toBeGreaterThan(0)
        expect(evaluateSdf(field, [a, y, max[2]])).toBeGreaterThan(0)
      }
      for (let c = min[2]; c <= max[2] + 1e-9; c += 0.2) {
        expect(evaluateSdf(field, [min[0], y, c])).toBeGreaterThan(0)
        expect(evaluateSdf(field, [max[0], y, c])).toBeGreaterThan(0)
      }
    }
    // Cubic cells.
    const step = [0, 1, 2].map(a => (ROCK_BOUNDS.max[a]! - ROCK_BOUNDS.min[a]!) / ROCK_CELLS[a]!)
    expect(step[1]).toBeCloseTo(step[0]!, 2)
    expect(step[2]).toBeCloseTo(step[0]!, 2)
  })
})
