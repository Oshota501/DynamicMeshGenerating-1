/**
 * Plain data types that describe animated height fields.
 *
 * @packageDocumentation
 */

import type { Vec2 } from '../field/types.js'

/**
 * Which plane a height field lies in.
 * `xz` maps a local point to `(u, v, w) = (x, z, y)` and is used for seas and floors.
 * `xy` maps a local point to `(u, v, w) = (x, y, z)` and is used for walls.
 */
export type SurfaceOrientation = 'xz' | 'xy'

/** A travelling sine wave: `amplitude * sin((2π / wavelength) * (dot(direction, uv) - speed * t) + phase)`. */
export interface Wave {
  /** Peak height in scene units. May be negative. */
  readonly amplitude: number
  /** Positive distance between crests in scene units. */
  readonly wavelength: number
  /** Unit direction of travel in the `(u, v)` plane. */
  readonly direction: Vec2
  /** Travel speed in scene units per second. May be negative. */
  readonly speed: number
  /** Phase offset in radians. Defaults to `0`. */
  readonly phase?: number
}

/** A regular grid of height samples, bilinearly interpolated and clamped at the edges. */
export interface HeightMap {
  /** Number of sample columns and rows. Each must be an integer of at least 2. */
  readonly resolution: readonly [columns: number, rows: number]
  /** `(u, v)` coordinate of the first sample. */
  readonly origin: Vec2
  /** Positive extent so that the last sample sits at `origin + size`. */
  readonly size: Vec2
  /** Row major samples: `samples[row * columns + column]`, in scene units. */
  readonly samples: readonly number[]
}

/** A rectangle of replacement samples for {@link patchHeightMap}. */
export interface HeightMapPatch {
  /** Zero based `[column, row]` of the first replaced sample. */
  readonly start: readonly [column: number, row: number]
  /** Positive integer `[columns, rows]` of the replaced rectangle. */
  readonly size: readonly [columns: number, rows: number]
  /** Row major replacement samples, `size[0] * size[1]` values. */
  readonly samples: readonly number[]
}

/** Everything that defines `height(u, v, t)`: the sum of all waves plus the optional map. */
export interface HeightProfile {
  /** Waves added together. May be empty. */
  readonly waves: readonly Wave[]
  /** Optional static height map added to the waves. */
  readonly heightMap?: HeightMap
}
