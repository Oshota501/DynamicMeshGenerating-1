/**
 * Validation, editing and CPU evaluation of height profiles.
 *
 * @packageDocumentation
 */

import type { HeightMap, HeightMapPatch, HeightProfile, Wave } from './types.js'

/** Tolerance used when checking that direction vectors have unit length. */
const UNIT_TOLERANCE = 1e-4

/**
 * Throws a `RangeError` unless `value` is a finite number.
 *
 * @param value - The value to check.
 * @param name - Human readable path used in the error message.
 * @returns The value, typed as a number.
 */
export function requireFinite(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, got ${String(value)}`)
  }
  return value
}

/**
 * Throws a `RangeError` unless `value` is a finite number greater than zero.
 *
 * @param value - The value to check.
 * @param name - Human readable path used in the error message.
 * @returns The value, typed as a number.
 */
export function requirePositive(value: unknown, name: string): number {
  const n = requireFinite(value, name)
  if (n <= 0) throw new RangeError(`${name} must be positive, got ${n}`)
  return n
}

/**
 * Throws a `RangeError` unless `value` is an integer of at least `min`.
 *
 * @param value - The value to check.
 * @param name - Human readable path used in the error message.
 * @param min - Smallest accepted integer.
 * @returns The value, typed as a number.
 */
export function requireInteger(value: unknown, name: string, min: number): number {
  const n = requireFinite(value, name)
  if (!Number.isInteger(n) || n < min) {
    throw new RangeError(`${name} must be an integer of at least ${min}, got ${n}`)
  }
  return n
}

/**
 * Throws a `RangeError` unless `value` is an array of `length` finite numbers.
 *
 * @param value - The value to check.
 * @param length - Required number of components.
 * @param name - Human readable path used in the error message.
 * @returns A fresh copy of the numbers.
 */
export function requireTuple(value: unknown, length: number, name: string): number[] {
  if (!Array.isArray(value) || value.length !== length) {
    throw new RangeError(`${name} must be an array of ${length} numbers`)
  }
  return value.map((v, i) => requireFinite(v, `${name}[${i}]`))
}

/**
 * Throws a `RangeError` unless `values` has unit length within a small tolerance.
 *
 * @param values - Vector components.
 * @param name - Human readable path used in the error message.
 */
export function requireUnit(values: readonly number[], name: string): void {
  const len = Math.hypot(...values)
  if (Math.abs(len - 1) > UNIT_TOLERANCE) {
    throw new RangeError(`${name} must have unit length, got length ${len}`)
  }
}

/**
 * Validates a wave and returns a frozen copy.
 *
 * @param wave - The wave to validate.
 * @param name - Human readable path used in error messages.
 * @returns A validated, frozen snapshot.
 * @throws RangeError when a value is not finite, the wavelength is not positive or the direction is not a unit vector.
 */
function validateWave(wave: Wave, name: string): Wave {
  if (typeof wave !== 'object' || wave === null) throw new RangeError(`${name} must be an object`)
  const direction = requireTuple(wave.direction, 2, `${name}.direction`)
  requireUnit(direction, `${name}.direction`)
  return Object.freeze({
    amplitude: requireFinite(wave.amplitude, `${name}.amplitude`),
    wavelength: requirePositive(wave.wavelength, `${name}.wavelength`),
    direction: Object.freeze(direction as [number, number]),
    speed: requireFinite(wave.speed, `${name}.speed`),
    phase: wave.phase === undefined ? 0 : requireFinite(wave.phase, `${name}.phase`),
  })
}

/**
 * Validates a height map and returns a frozen copy.
 *
 * @param map - The map to validate.
 * @param name - Human readable path used in error messages.
 * @returns A validated, frozen snapshot.
 * @throws RangeError when the resolution, size or samples are invalid.
 */
export function validateHeightMap(map: HeightMap, name = 'heightMap'): HeightMap {
  if (typeof map !== 'object' || map === null) throw new RangeError(`${name} must be an object`)
  const resolution = requireTuple(map.resolution, 2, `${name}.resolution`)
  const columns = requireInteger(resolution[0], `${name}.resolution[0]`, 2)
  const rows = requireInteger(resolution[1], `${name}.resolution[1]`, 2)
  const origin = requireTuple(map.origin, 2, `${name}.origin`)
  const size = requireTuple(map.size, 2, `${name}.size`)
  size.forEach((s, i) => requirePositive(s, `${name}.size[${i}]`))
  if (!Array.isArray(map.samples) || map.samples.length !== columns * rows) {
    throw new RangeError(`${name}.samples must contain ${columns * rows} values`)
  }
  const samples = map.samples.map((s, i) => requireFinite(s, `${name}.samples[${i}]`))
  return Object.freeze({
    resolution: Object.freeze([columns, rows] as const),
    origin: Object.freeze(origin as [number, number]),
    size: Object.freeze(size as [number, number]),
    samples: Object.freeze(samples),
  })
}

/**
 * Validates a height profile and returns a deeply frozen snapshot that later edits to the input cannot affect.
 *
 * @param profile - The profile to validate.
 * @param name - Human readable path used in error messages.
 * @returns A validated, frozen snapshot with every optional value filled in.
 * @throws RangeError when any value is invalid.
 */
export function validateHeightProfile(profile: HeightProfile, name = 'profile'): HeightProfile {
  if (typeof profile !== 'object' || profile === null) throw new RangeError(`${name} must be an object`)
  if (!Array.isArray(profile.waves)) throw new RangeError(`${name}.waves must be an array`)
  const waves = Object.freeze(profile.waves.map((w, i) => validateWave(w, `${name}.waves[${i}]`)))
  if (profile.heightMap === undefined) return Object.freeze({ waves })
  return Object.freeze({ waves, heightMap: validateHeightMap(profile.heightMap, `${name}.heightMap`) })
}

/**
 * Returns a new height map in which one rectangle of samples has been replaced.
 * The input map is not modified.
 *
 * @param map - The map to edit.
 * @param patch - The rectangle and its row major replacement samples.
 * @returns A new, frozen height map.
 * @throws RangeError when the map or patch is invalid or the rectangle does not fit inside the map.
 *
 * @example
 * ```ts
 * const edited = patchHeightMap(map, { start: [1, 1], size: [1, 1], samples: [0.4] })
 * ```
 */
export function patchHeightMap(map: HeightMap, patch: HeightMapPatch): HeightMap {
  const base = validateHeightMap(map, 'map')
  if (typeof patch !== 'object' || patch === null) throw new RangeError('patch must be an object')
  const start = requireTuple(patch.start, 2, 'patch.start')
  const size = requireTuple(patch.size, 2, 'patch.size')
  const c0 = requireInteger(start[0], 'patch.start[0]', 0)
  const r0 = requireInteger(start[1], 'patch.start[1]', 0)
  const w = requireInteger(size[0], 'patch.size[0]', 1)
  const h = requireInteger(size[1], 'patch.size[1]', 1)
  const [columns, rows] = base.resolution
  if (c0 + w > columns || r0 + h > rows) {
    throw new RangeError(`patch rectangle [${c0}, ${r0}] + [${w}, ${h}] does not fit a ${columns}x${rows} map`)
  }
  if (!Array.isArray(patch.samples) || patch.samples.length !== w * h) {
    throw new RangeError(`patch.samples must contain ${w * h} values`)
  }
  const samples = base.samples.slice()
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      samples[(r0 + r) * columns + c0 + c] = requireFinite(patch.samples[r * w + c], `patch.samples[${r * w + c}]`)
    }
  }
  return Object.freeze({ ...base, samples: Object.freeze(samples) })
}

/**
 * Returns an upper bound for `|height(u, v, t)|`: the sum of absolute wave amplitudes
 * plus the largest absolute map sample.
 *
 * @param profile - A validated profile.
 * @returns A non negative bound in scene units.
 */
export function heightBound(profile: HeightProfile): number {
  let bound = 0
  for (const wave of profile.waves) bound += Math.abs(wave.amplitude)
  if (profile.heightMap) {
    let max = 0
    for (const s of profile.heightMap.samples) max = Math.max(max, Math.abs(s))
    bound += max
  }
  return bound
}

/**
 * Bilinearly samples a height map with edge clamping.
 *
 * @param map - A validated height map.
 * @param u - First surface coordinate.
 * @param v - Second surface coordinate.
 * @returns The interpolated height.
 */
export function sampleHeightMap(map: HeightMap, u: number, v: number): number {
  const [columns, rows] = map.resolution
  const fx = Math.min(Math.max(((u - map.origin[0]) / map.size[0]) * (columns - 1), 0), columns - 1)
  const fy = Math.min(Math.max(((v - map.origin[1]) / map.size[1]) * (rows - 1), 0), rows - 1)
  const x0 = Math.min(Math.floor(fx), columns - 2)
  const y0 = Math.min(Math.floor(fy), rows - 2)
  const tx = fx - x0
  const ty = fy - y0
  const s = (c: number, r: number): number => map.samples[r * columns + c] ?? 0
  const top = s(x0, y0) * (1 - tx) + s(x0 + 1, y0) * tx
  const bottom = s(x0, y0 + 1) * (1 - tx) + s(x0 + 1, y0 + 1) * tx
  return top * (1 - ty) + bottom * ty
}

/**
 * Evaluates `height(u, v, t)` on the CPU. This is the reference for the GPU implementation.
 *
 * @param profile - A validated profile.
 * @param u - First surface coordinate in scene units.
 * @param v - Second surface coordinate in scene units.
 * @param timeSeconds - Time in seconds.
 * @returns The height in scene units.
 */
export function evaluateHeight(profile: HeightProfile, u: number, v: number, timeSeconds: number): number {
  let height = 0
  for (const wave of profile.waves) {
    const k = (2 * Math.PI) / wave.wavelength
    const along = wave.direction[0] * u + wave.direction[1] * v
    height += wave.amplitude * Math.sin(k * (along - wave.speed * timeSeconds) + (wave.phase ?? 0))
  }
  if (profile.heightMap) height += sampleHeightMap(profile.heightMap, u, v)
  return height
}

/** Height and its partial derivatives at one point and time, returned by {@link evaluateHeightDerivatives}. */
export interface HeightDerivatives {
  /** `height(u, v, t)` in scene units. */
  readonly height: number
  /** `∂height/∂u`, dimensionless. */
  readonly du: number
  /** `∂height/∂v`, dimensionless. */
  readonly dv: number
  /** `∂height/∂t` in scene units per second. Only the waves move, so the map never contributes. */
  readonly dt: number
}

/**
 * Evaluates `height(u, v, t)` together with its partial derivatives on the CPU. The gradient matches
 * the one the GPU uses for the mesh normals: inside a map cell it is the derivative of the bilinear
 * interpolation, and outside the map (where the map is clamped to its edge samples) the map adds no
 * slope along the clamped axis.
 *
 * @param profile - A validated profile.
 * @param u - First surface coordinate in scene units.
 * @param v - Second surface coordinate in scene units.
 * @param timeSeconds - Time in seconds.
 * @returns Height, spatial gradient and time derivative.
 */
export function evaluateHeightDerivatives(
  profile: HeightProfile,
  u: number,
  v: number,
  timeSeconds: number,
): HeightDerivatives {
  let height = 0
  let du = 0
  let dv = 0
  let dt = 0
  for (const wave of profile.waves) {
    const k = (2 * Math.PI) / wave.wavelength
    const along = wave.direction[0] * u + wave.direction[1] * v
    const theta = k * (along - wave.speed * timeSeconds) + (wave.phase ?? 0)
    height += wave.amplitude * Math.sin(theta)
    const slope = wave.amplitude * k * Math.cos(theta)
    du += slope * wave.direction[0]
    dv += slope * wave.direction[1]
    dt -= slope * wave.speed
  }
  const map = profile.heightMap
  if (map) {
    const [columns, rows] = map.resolution
    const cMax = columns - 1
    const rMax = rows - 1
    const fxRaw = ((u - map.origin[0]) / map.size[0]) * cMax
    const fyRaw = ((v - map.origin[1]) / map.size[1]) * rMax
    const fx = Math.min(Math.max(fxRaw, 0), cMax)
    const fy = Math.min(Math.max(fyRaw, 0), rMax)
    const x0 = Math.min(Math.floor(fx), columns - 2)
    const y0 = Math.min(Math.floor(fy), rows - 2)
    const tx = fx - x0
    const ty = fy - y0
    const i00 = y0 * columns + x0
    const s00 = map.samples[i00] ?? 0
    const s10 = map.samples[i00 + 1] ?? 0
    const s01 = map.samples[i00 + columns] ?? 0
    const s11 = map.samples[i00 + columns + 1] ?? 0
    height += (s00 * (1 - tx) + s10 * tx) * (1 - ty) + (s01 * (1 - tx) + s11 * tx) * ty
    if (fxRaw >= 0 && fxRaw <= cMax) du += ((s10 - s00) * (1 - ty) + (s11 - s01) * ty) * (cMax / map.size[0])
    if (fyRaw >= 0 && fyRaw <= rMax) dv += ((s01 - s00) * (1 - tx) + (s11 - s10) * tx) * (rMax / map.size[1])
  }
  return { height, du, dv, dt }
}
