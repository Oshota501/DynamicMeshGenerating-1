/**
 * Checks the URL option parsing of the black hole example: valid values pass through, and invalid
 * values never reach the camera or the shader generator (GitHub issue #4).
 */
import { describe, expect, it, vi } from 'vitest'
import type { AccretionDisk } from '../examples/src/blackhole/disk.js'
import {
  BLACK_HOLE_QUALITY_NAMES,
  DEFAULT_DISTANCE,
  DEFAULT_ELEVATION_DEG,
  MAX_DISTANCE,
  MAX_ELEVATION_DEG,
  MIN_DISTANCE,
  RAYS_PER_CSS_PIXEL,
  defaultSamplesPerAxis,
  isBlackHoleQuality,
  isSamplesPerAxis,
  parseBlackHoleOptions,
  type SamplesPerAxis,
} from '../examples/src/blackhole/options.js'

// The tracer only needs the disk's radii here; the real module would build the library's GPU mesh.
vi.mock('../examples/src/blackhole/disk.js', () => ({ DISK_INNER_RADIUS: 3, DISK_OUTER_RADIUS: 12 }))

/** Device pixel ratio of a standard density screen. */
const STANDARD_DPR = 1

/** Device pixel ratio of a high density screen. */
const HIGH_DPR = 2

describe('parseBlackHoleOptions defaults', () => {
  it('uses the defaults without warnings when no option is given', () => {
    const options = parseBlackHoleOptions('', STANDARD_DPR)
    expect(options).toEqual({
      quality: 'medium',
      pixelRatio: 1,
      elevationDeg: DEFAULT_ELEVATION_DEG,
      distance: DEFAULT_DISTANCE,
      samplesPerAxis: 2,
      grid: false,
      doppler: true,
      warnings: [],
    })
    expect(DEFAULT_ELEVATION_DEG).toBe(8)
    expect(DEFAULT_DISTANCE).toBe(28)
  })

  it('traces 2 × 2 rays below a device pixel ratio of 2 and one ray from 2 up', () => {
    expect(defaultSamplesPerAxis(1)).toBe(2)
    expect(defaultSamplesPerAxis(1.5)).toBe(2)
    expect(defaultSamplesPerAxis(2)).toBe(1)
    expect(defaultSamplesPerAxis(3)).toBe(1)
    expect(parseBlackHoleOptions('', STANDARD_DPR).samplesPerAxis).toBe(2)
    expect(parseBlackHoleOptions('', HIGH_DPR).samplesPerAxis).toBe(1)
  })

  it('accepts a query string with or without "?" and parsed parameters', () => {
    const query = 'elevation=35&distance=40&ss=1'
    const expected = parseBlackHoleOptions(query, STANDARD_DPR)
    expect(expected).toMatchObject({ elevationDeg: 35, distance: 40, samplesPerAxis: 1, warnings: [] })
    expect(parseBlackHoleOptions(`?${query}`, STANDARD_DPR)).toEqual(expected)
    expect(parseBlackHoleOptions(new URLSearchParams(query), STANDARD_DPR)).toEqual(expected)
  })

  it('ignores options it does not handle, such as t and capture', () => {
    expect(parseBlackHoleOptions('?capture&t=2', STANDARD_DPR).warnings).toEqual([])
  })
})

describe('parseBlackHoleOptions ss', () => {
  it('accepts 1 and 2 on any screen', () => {
    for (const dpr of [STANDARD_DPR, HIGH_DPR]) {
      expect(parseBlackHoleOptions('ss=1', dpr)).toMatchObject({ samplesPerAxis: 1, warnings: [] })
      expect(parseBlackHoleOptions('ss=2', dpr)).toMatchObject({ samplesPerAxis: 2, warnings: [] })
    }
  })

  it.each(['abc', '', ' ', 'NaN', '0', '3', '4', '100', '-1', '1.5', 'Infinity', '1e9'])(
    'falls back to the screen default with a warning for ss=%j',
    (value) => {
      const query = `ss=${encodeURIComponent(value)}`
      const standard = parseBlackHoleOptions(query, STANDARD_DPR)
      expect(standard.samplesPerAxis).toBe(2)
      expect(standard.warnings).toHaveLength(1)
      expect(standard.warnings[0]).toContain('ss=')
      expect(standard.warnings[0]).toContain('expected 1 or 2')
      expect(parseBlackHoleOptions(query, HIGH_DPR).samplesPerAxis).toBe(1)
    },
  )
})

describe('parseBlackHoleOptions distance', () => {
  it.each([MIN_DISTANCE, 12.5, DEFAULT_DISTANCE, MAX_DISTANCE])('keeps distance=%s', (value) => {
    expect(parseBlackHoleOptions(`distance=${value}`, STANDARD_DPR)).toMatchObject({ distance: value, warnings: [] })
  })

  it.each(['abc', '', 'NaN', 'Infinity', '-Infinity', '1e999'])('falls back to the default with a warning for distance=%j', (value) => {
    const options = parseBlackHoleOptions(`ss=1&distance=${encodeURIComponent(value)}`, STANDARD_DPR)
    expect(options.distance).toBe(DEFAULT_DISTANCE)
    expect(options.samplesPerAxis).toBe(1)
    expect(options.warnings).toHaveLength(1)
    expect(options.warnings[0]).toContain('distance=')
  })

  it.each([
    ['0', MIN_DISTANCE],
    ['-5', MIN_DISTANCE],
    ['5.99', MIN_DISTANCE],
    ['80.5', MAX_DISTANCE],
    ['1e6', MAX_DISTANCE],
  ])('clamps distance=%s to %s with a warning', (value, expected) => {
    const options = parseBlackHoleOptions(`distance=${value}`, STANDARD_DPR)
    expect(options.distance).toBe(expected)
    expect(options.warnings).toHaveLength(1)
    expect(options.warnings[0]).toContain('outside')
  })
})

describe('parseBlackHoleOptions elevation', () => {
  it.each([-MAX_ELEVATION_DEG, -30, 0, 8, 35, 60.5, MAX_ELEVATION_DEG])('keeps elevation=%s', (value) => {
    expect(parseBlackHoleOptions(`elevation=${value}`, STANDARD_DPR)).toMatchObject({ elevationDeg: value, warnings: [] })
  })

  it.each(['abc', '', 'NaN', 'Infinity', '8deg'])('falls back to the default with a warning for elevation=%j', (value) => {
    const options = parseBlackHoleOptions(`ss=1&elevation=${encodeURIComponent(value)}`, STANDARD_DPR)
    expect(options.elevationDeg).toBe(DEFAULT_ELEVATION_DEG)
    expect(options.warnings).toHaveLength(1)
    expect(options.warnings[0]).toContain('elevation=')
  })

  it.each([
    ['90', MAX_ELEVATION_DEG],
    ['400', MAX_ELEVATION_DEG],
    ['-90', -MAX_ELEVATION_DEG],
  ])('clamps elevation=%s to %s so the camera never sits on the pole', (value, expected) => {
    const options = parseBlackHoleOptions(`elevation=${value}`, STANDARD_DPR)
    expect(options.elevationDeg).toBe(expected)
    expect(options.warnings).toHaveLength(1)
  })
})

describe('parseBlackHoleOptions switches', () => {
  it('reads sky=grid and doppler=0 / 1', () => {
    expect(parseBlackHoleOptions('sky=grid&doppler=0', STANDARD_DPR)).toMatchObject({ grid: true, doppler: false, warnings: [] })
    expect(parseBlackHoleOptions('doppler=1', STANDARD_DPR)).toMatchObject({ grid: false, doppler: true, warnings: [] })
  })

  it('keeps the defaults with a warning for unknown values', () => {
    const options = parseBlackHoleOptions('sky=nebula&doppler=off', STANDARD_DPR)
    expect(options).toMatchObject({ grid: false, doppler: true })
    expect(options.warnings).toHaveLength(2)
  })
})

describe('parseBlackHoleOptions with several invalid values', () => {
  it('returns only finite values and a warning per corrected option (the cases of issue #4)', () => {
    const options = parseBlackHoleOptions('?capture&ss=abc&distance=abc&elevation=abc', STANDARD_DPR)
    expect(options).toMatchObject({
      elevationDeg: DEFAULT_ELEVATION_DEG,
      distance: DEFAULT_DISTANCE,
      samplesPerAxis: 2,
    })
    expect(options.warnings).toHaveLength(3)
    for (const value of [options.elevationDeg, options.distance, options.samplesPerAxis]) {
      expect(Number.isFinite(value)).toBe(true)
    }
  })

  it('shortens very long values in warnings', () => {
    const options = parseBlackHoleOptions(`ss=${'9'.repeat(500)}`, STANDARD_DPR)
    expect(options.warnings[0]?.length).toBeLessThan(120)
  })
})

describe('isSamplesPerAxis', () => {
  it('accepts only the integers 1 and 2', () => {
    expect(isSamplesPerAxis(1)).toBe(true)
    expect(isSamplesPerAxis(2)).toBe(true)
    for (const value of [0, 3, 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY, '1', null, undefined]) {
      expect(isSamplesPerAxis(value)).toBe(false)
    }
  })
})

describe('BlackHoleView samplesPerAxis check', () => {
  it.each([Number.NaN, 0, 3, 1.5, -1, Number.POSITIVE_INFINITY])(
    'throws a RangeError for samplesPerAxis=%s before building any shader code',
    async (value) => {
      const { BlackHoleView } = await import('../examples/src/blackhole/tracer.js')
      const disk = {} as AccretionDisk
      expect(() => new BlackHoleView({ disk, samplesPerAxis: value as SamplesPerAxis })).toThrow(RangeError)
    },
  )
})

describe('quality presets', () => {
  it.each([STANDARD_DPR, HIGH_DPR])('trace 1, 4 and 16 rays per CSS pixel at a device pixel ratio of %s', (dpr) => {
    for (const quality of BLACK_HOLE_QUALITY_NAMES) {
      const options = parseBlackHoleOptions(`quality=${quality}`, dpr)
      expect(options.quality).toBe(quality)
      expect(options.warnings).toEqual([])
      const rays = options.pixelRatio ** 2 * options.samplesPerAxis ** 2
      expect(rays).toBe(RAYS_PER_CSS_PIXEL[quality])
    }
    expect(RAYS_PER_CSS_PIXEL).toEqual({ low: 1, medium: 4, high: 16 })
  })

  it('maps each preset to a pixel ratio and rays per pixel', () => {
    expect(parseBlackHoleOptions('quality=low', HIGH_DPR)).toMatchObject({ pixelRatio: 1, samplesPerAxis: 1 })
    expect(parseBlackHoleOptions('quality=medium', HIGH_DPR)).toMatchObject({ pixelRatio: 2, samplesPerAxis: 1 })
    expect(parseBlackHoleOptions('quality=medium', STANDARD_DPR)).toMatchObject({ pixelRatio: 1, samplesPerAxis: 2 })
    expect(parseBlackHoleOptions('quality=high', STANDARD_DPR)).toMatchObject({ pixelRatio: 2, samplesPerAxis: 2 })
    // Screens denser than 2× are drawn at 2×, as in the other examples.
    expect(parseBlackHoleOptions('quality=medium', 3)).toMatchObject({ pixelRatio: 2, samplesPerAxis: 1 })
  })

  it('is medium without ?quality, as before presets existed', () => {
    for (const dpr of [STANDARD_DPR, 1.5, HIGH_DPR]) {
      const options = parseBlackHoleOptions('', dpr)
      expect(options.quality).toBe('medium')
      expect(options.samplesPerAxis).toBe(defaultSamplesPerAxis(dpr))
      expect(options.pixelRatio).toBe(Math.min(dpr, 2))
    }
  })

  it('lets a valid ?ss override the preset and ignores an invalid one', () => {
    expect(parseBlackHoleOptions('quality=low&ss=2', STANDARD_DPR)).toMatchObject({ pixelRatio: 1, samplesPerAxis: 2, warnings: [] })
    expect(parseBlackHoleOptions('quality=high&ss=1', STANDARD_DPR)).toMatchObject({ pixelRatio: 2, samplesPerAxis: 1, warnings: [] })
    const invalid = parseBlackHoleOptions('quality=low&ss=abc', STANDARD_DPR)
    expect(invalid.samplesPerAxis).toBe(1)
    expect(invalid.warnings).toHaveLength(1)
    expect(invalid.warnings[0]).toContain('Using the default 1')
  })

  it.each(['', 'ultra', 'LOW', '1', 'medium '])('falls back to medium with a warning for quality=%j', (value) => {
    const options = parseBlackHoleOptions(`quality=${encodeURIComponent(value)}`, STANDARD_DPR)
    expect(options.quality).toBe('medium')
    expect(options.pixelRatio).toBe(1)
    expect(options.samplesPerAxis).toBe(2)
    expect(options.warnings).toHaveLength(1)
    expect(options.warnings[0]).toContain('quality=')
  })

  it('recognises only the preset names', () => {
    for (const name of BLACK_HOLE_QUALITY_NAMES) expect(isBlackHoleQuality(name)).toBe(true)
    for (const value of ['ultra', 'High', '', null, undefined, 1]) expect(isBlackHoleQuality(value)).toBe(false)
  })
})
