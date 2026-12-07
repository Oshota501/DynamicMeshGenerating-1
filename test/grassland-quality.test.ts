/**
 * Checks the quality presets of the grassland example: preset values, `?grass` / `?sky` / `?steps`
 * overrides with validation, and the grass level scaling that keeps the covered area.
 */
import { describe, expect, it } from 'vitest'
import { GRASS_LEVELS } from '../examples/src/grassland/grass.js'
import {
  CLOUD_STEPS_RANGE,
  GRASSLAND_QUALITY,
  GRASSLAND_QUALITY_NAMES,
  GRASS_DENSITY_RANGE,
  SKY_SCALE_RANGE,
  bladeCount,
  isGrasslandQualityName,
  parseGrasslandSettings,
  scaleGrassLevels,
} from '../examples/src/grassland/quality.js'

describe('parseGrasslandSettings', () => {
  it('is medium without options and keeps the earlier defaults', () => {
    expect(parseGrasslandSettings('', 1)).toEqual({ quality: 'medium', grassDensity: 1, skyScale: 1, cloudSteps: 320, warnings: [] })
    // On a 2× screen the clouds are marched once per CSS pixel, as before presets existed.
    expect(parseGrasslandSettings('', 2).skyScale).toBe(0.5)
  })

  it('applies each preset', () => {
    expect(parseGrasslandSettings('quality=low', 1)).toMatchObject({ grassDensity: 0.4, skyScale: 0.5, cloudSteps: 192, warnings: [] })
    expect(parseGrasslandSettings('quality=low', 2)).toMatchObject({ skyScale: 0.25 })
    expect(parseGrasslandSettings('quality=high', 1)).toMatchObject({ grassDensity: 1.6, skyScale: 1, cloudSteps: 320, warnings: [] })
    expect(parseGrasslandSettings('quality=high', 2)).toMatchObject({ skyScale: 1 })
  })

  it('orders the presets by cost', () => {
    const [low, medium, high] = GRASSLAND_QUALITY_NAMES.map((name) => GRASSLAND_QUALITY[name])
    expect(low!.grassDensity).toBeLessThan(medium!.grassDensity)
    expect(medium!.grassDensity).toBeLessThan(high!.grassDensity)
    expect(low!.skyPerCssPixel).toBeLessThan(medium!.skyPerCssPixel)
    expect(medium!.skyPerCssPixel).toBeLessThan(high!.skyPerCssPixel)
    expect(low!.cloudSteps).toBeLessThanOrEqual(medium!.cloudSteps)
  })

  it('lets single options override the preset', () => {
    expect(parseGrasslandSettings('quality=low&grass=1.2&sky=0.75&steps=240', 1)).toEqual({
      quality: 'low',
      grassDensity: 1.2,
      skyScale: 0.75,
      cloudSteps: 240,
      warnings: [],
    })
  })

  it.each(['ultra', '', 'High'])('falls back to medium with a warning for quality=%j', (value) => {
    const settings = parseGrasslandSettings(`quality=${value}`, 1)
    expect(settings.quality).toBe('medium')
    expect(settings.grassDensity).toBe(1)
    expect(settings.warnings).toHaveLength(1)
  })

  it.each(['grass', 'sky', 'steps'])('ignores a non-numeric %s with a warning', (name) => {
    for (const value of ['abc', '', 'NaN', 'Infinity']) {
      const settings = parseGrasslandSettings(`quality=low&${name}=${value}`, 1)
      expect(settings).toMatchObject({ grassDensity: 0.4, skyScale: 0.5, cloudSteps: 192 })
      expect(settings.warnings).toHaveLength(1)
    }
  })

  it('clamps out of range values and rounds the steps', () => {
    const low = parseGrasslandSettings('grass=0&sky=-1&steps=3', 1)
    expect(low).toMatchObject({ grassDensity: GRASS_DENSITY_RANGE[0], skyScale: SKY_SCALE_RANGE[0], cloudSteps: CLOUD_STEPS_RANGE[0] })
    expect(low.warnings).toHaveLength(3)
    const high = parseGrasslandSettings('grass=50&sky=4&steps=99999', 1)
    expect(high).toMatchObject({ grassDensity: GRASS_DENSITY_RANGE[1], skyScale: SKY_SCALE_RANGE[1], cloudSteps: CLOUD_STEPS_RANGE[1] })
    const rounded = parseGrasslandSettings('steps=200.4', 1)
    expect(rounded.cloudSteps).toBe(200)
    expect(rounded.warnings).toHaveLength(1)
  })

  it('treats a broken pixel ratio as 1', () => {
    expect(parseGrasslandSettings('', Number.NaN).skyScale).toBe(1)
    expect(parseGrasslandSettings('', 0).skyScale).toBe(1)
  })

  it('recognises only the preset names', () => {
    for (const name of GRASSLAND_QUALITY_NAMES) expect(isGrasslandQualityName(name)).toBe(true)
    for (const value of ['ultra', 'Low', '', null, 2]) expect(isGrasslandQualityName(value)).toBe(false)
  })
})

describe('scaleGrassLevels', () => {
  it('keeps the levels unchanged at density 1', () => {
    expect(scaleGrassLevels(GRASS_LEVELS, 1)).toEqual(GRASS_LEVELS)
  })

  it.each([0.4, 1.6, 0.1, 3])('changes the blade count about in proportion to density %s and keeps the covered area', (density) => {
    const scaled = scaleGrassLevels(GRASS_LEVELS, density)
    const ratio = bladeCount(scaled) / bladeCount(GRASS_LEVELS)
    expect(Math.abs(ratio - density) / density).toBeLessThan(0.02)
    scaled.forEach((level, i) => {
      const base = GRASS_LEVELS[i]!
      expect(level.grid % 2).toBe(0)
      expect(level.cell * level.grid).toBeCloseTo(base.cell * base.grid, 9)
      // Sparser blades are wider in proportion to their spacing.
      expect(level.widthScale / level.cell).toBeCloseTo(base.widthScale / base.cell, 9)
      expect(level.fadeOut).toEqual(base.fadeOut)
    })
  })

  it('draws about 0.24, 0.61 and 0.97 million blades for the presets', () => {
    const counts = GRASSLAND_QUALITY_NAMES.map((name) => bladeCount(scaleGrassLevels(GRASS_LEVELS, GRASSLAND_QUALITY[name].grassDensity)))
    expect(counts.map((n) => Math.round(n / 10000) / 100)).toEqual([0.24, 0.61, 0.97])
  })

  it('rejects a density that is not positive', () => {
    for (const density of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => scaleGrassLevels(GRASS_LEVELS, density)).toThrow(RangeError)
    }
  })
})
