/**
 * Deterministic CPU noise used to build the terrain height map.
 *
 * @packageDocumentation
 */

/**
 * Hashes an integer lattice point to a value in `[0, 1)`.
 *
 * @param x - Integer column.
 * @param y - Integer row.
 * @param seed - Integer seed.
 * @returns A pseudo random value in `[0, 1)`.
 */
export function hashLattice(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b9)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/**
 * Quintic fade curve used by gradient noise.
 *
 * @param t - Value in `[0, 1]`.
 * @returns Smoothed value in `[0, 1]`.
 */
function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

/**
 * Dot product of a pseudo random unit gradient at a lattice point with an offset.
 *
 * @param ix - Lattice column.
 * @param iy - Lattice row.
 * @param dx - Offset from the lattice point along x.
 * @param dy - Offset from the lattice point along y.
 * @param seed - Integer seed.
 * @returns The projected gradient.
 */
function gradient(ix: number, iy: number, dx: number, dy: number, seed: number): number {
  const a = hashLattice(ix, iy, seed) * Math.PI * 2
  return Math.cos(a) * dx + Math.sin(a) * dy
}

/**
 * 2D gradient (Perlin style) noise, roughly in `[-0.7, 0.7]`.
 *
 * @param x - Coordinate along x, one lattice cell per unit.
 * @param y - Coordinate along y.
 * @param seed - Integer seed.
 * @returns The noise value.
 */
export function gradientNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const u = fade(fx)
  const v = fade(fy)
  const a = gradient(ix, iy, fx, fy, seed)
  const b = gradient(ix + 1, iy, fx - 1, fy, seed)
  const c = gradient(ix, iy + 1, fx, fy - 1, seed)
  const d = gradient(ix + 1, iy + 1, fx - 1, fy - 1, seed)
  const ab = a + (b - a) * u
  const cd = c + (d - c) * u
  return ab + (cd - ab) * v
}

/**
 * Fractal sum of {@link gradientNoise} octaves, roughly in `[-1, 1]`.
 *
 * @param x - Coordinate along x.
 * @param y - Coordinate along y.
 * @param octaves - Number of octaves, at least 1.
 * @param seed - Integer seed.
 * @param gain - Amplitude ratio between octaves.
 * @returns The fractal noise value.
 */
export function fractalNoise(x: number, y: number, octaves: number, seed: number, gain = 0.5): number {
  let sum = 0
  let amplitude = 1
  let norm = 0
  let fx = x
  let fy = y
  for (let o = 0; o < octaves; o++) {
    sum += amplitude * gradientNoise(fx, fy, seed + o * 101)
    norm += amplitude
    amplitude *= gain
    // Rotate a little between octaves to hide the lattice directions.
    const rx = fx * 1.6 - fy * 1.2
    const ry = fx * 1.2 + fy * 1.6
    fx = rx + 5.2
    fy = ry - 1.3
  }
  return (sum / norm) * 1.4
}

/**
 * Hermite smooth step.
 *
 * @param edge0 - Value mapped to 0.
 * @param edge1 - Value mapped to 1.
 * @param x - Input value.
 * @returns The smoothed value in `[0, 1]`.
 */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1)
  return t * t * (3 - 2 * t)
}
