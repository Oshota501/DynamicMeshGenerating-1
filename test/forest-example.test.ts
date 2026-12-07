/**
 * Checks the CPU side of the forest example: URL options and the deterministic tree placement.
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_FOREST, parseForestSettings } from '../examples/src/forest/options.js'
import { BROADLEAF, CONIFER, forestDensity, placeTrees } from '../examples/src/forest/placement.js'

describe('parseForestSettings', () => {
  it('uses the defaults without options', () => {
    expect(parseForestSettings('')).toEqual({ ...DEFAULT_FOREST, warnings: [] })
  })

  it('reads every option', () => {
    expect(parseForestSettings('?trees=500&lod=30&shadows=0&shadowmap=4096&wind=2.5')).toEqual({
      trees: 500,
      lodDistance: 30,
      shadows: false,
      shadowMapSize: 4096,
      wind: 2.5,
      warnings: [],
    })
  })

  it('clamps or ignores invalid values with a warning', () => {
    const s = parseForestSettings('?trees=0&lod=abc&shadows=maybe&shadowmap=3000&wind=-1')
    expect(s).toMatchObject({ trees: 1, lodDistance: DEFAULT_FOREST.lodDistance, shadows: true, shadowMapSize: 2048, wind: 0 })
    expect(s.warnings).toHaveLength(5)
    expect(parseForestSettings('?trees=1e9').trees).toBe(200000)
    expect(parseForestSettings('?trees=12.6').trees).toBe(13)
  })
})

describe('placeTrees', () => {
  const forest = placeTrees(3000)

  it('places the requested number of trees, the same way every time', () => {
    expect(forest.count).toBe(3000)
    expect(Array.from(placeTrees(3000).positions.subarray(0, 30))).toEqual(Array.from(forest.positions.subarray(0, 30)))
    expect(forest.perSpecies[CONIFER] + forest.perSpecies[BROADLEAF]).toBe(3000)
    expect(forest.perSpecies[CONIFER]).toBeGreaterThan(300)
    expect(forest.perSpecies[BROADLEAF]).toBeGreaterThan(300)
  })

  it('keeps trees where the ground allows them, with plausible sizes and unit rotations', () => {
    for (let i = 0; i < forest.count; i++) {
      const x = forest.positions[i * 3]!
      const z = forest.positions[i * 3 + 2]!
      expect(forestDensity(x, z)).toBeGreaterThan(0)
      const height = forest.scales[i * 3 + 1]!
      expect(height).toBeGreaterThanOrEqual(8)
      expect(height).toBeLessThanOrEqual(21)
      const q = forest.orientations.subarray(i * 4, i * 4 + 4)
      expect(Math.hypot(...q)).toBeCloseTo(1, 5)
      expect(forest.stiffness[i]).toBeGreaterThan(0)
    }
  })

  it('stops at the room the ground has', () => {
    const crowded = placeTrees(200000)
    expect(crowded.count).toBeGreaterThan(20000)
    expect(crowded.count).toBeLessThanOrEqual(200000)
  })
})
