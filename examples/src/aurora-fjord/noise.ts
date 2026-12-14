/**
 * Fast deterministic CPU noise for the terrain height maps of the aurora fjord. A gradient table
 * replaces the trigonometry of the grassland's noise, which matters here because the mountains
 * sample about 700 000 points at start-up.
 *
 * @packageDocumentation
 */

/** Unit gradients at 32 evenly spaced angles, interleaved as x, y. */
const GRADIENTS = new Float64Array(64)
for (let i = 0; i < 32; i++) {
  GRADIENTS[2 * i] = Math.cos((i / 32) * Math.PI * 2)
  GRADIENTS[2 * i + 1] = Math.sin((i / 32) * Math.PI * 2)
}

/**
 * Hashes an integer lattice point to an index into the gradient table.
 *
 * @param x - Integer column.
 * @param y - Integer row.
 * @param seed - Integer seed.
 * @returns An index from 0 to 31.
 */
function lattice(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b9)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) & 31
}

/**
 * 2D gradient noise, roughly in `[-0.7, 0.7]`, smooth with a quintic fade.
 *
 * @param x - Coordinate along x, one lattice cell per unit.
 * @param y - Coordinate along y.
 * @param seed - Integer seed.
 * @returns The noise value.
 */
export function noise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
  const a = lattice(ix, iy, seed) * 2
  const b = lattice(ix + 1, iy, seed) * 2
  const c = lattice(ix, iy + 1, seed) * 2
  const d = lattice(ix + 1, iy + 1, seed) * 2
  const na = GRADIENTS[a]! * fx + GRADIENTS[a + 1]! * fy
  const nb = GRADIENTS[b]! * (fx - 1) + GRADIENTS[b + 1]! * fy
  const nc = GRADIENTS[c]! * fx + GRADIENTS[c + 1]! * (fy - 1)
  const nd = GRADIENTS[d]! * (fx - 1) + GRADIENTS[d + 1]! * (fy - 1)
  const ab = na + (nb - na) * u
  const cd = nc + (nd - nc) * u
  return ab + (cd - ab) * v
}

/**
 * Fractal sum of {@link noise} octaves, roughly in `[-1, 1]`. Each octave is rotated to hide the
 * lattice directions.
 *
 * @param x - Coordinate along x.
 * @param y - Coordinate along y.
 * @param octaves - Number of octaves, at least 1.
 * @param seed - Integer seed.
 * @param gain - Amplitude ratio between octaves.
 * @returns The fractal noise value.
 */
export function fbm(x: number, y: number, octaves: number, seed: number, gain = 0.5): number {
  let sum = 0
  let amplitude = 1
  let norm = 0
  let fx = x
  let fy = y
  for (let o = 0; o < octaves; o++) {
    sum += amplitude * noise(fx, fy, seed + o * 101)
    norm += amplitude
    amplitude *= gain
    const rx = fx * 1.6 - fy * 1.2
    fy = fx * 1.2 + fy * 1.6 - 1.3
    fx = rx + 5.2
  }
  return (sum / norm) * 1.4
}

/**
 * Ridged multifractal noise in `[0, 1]`: sharp crests where the underlying noise crosses zero, with
 * each octave weighted by the previous one so detail gathers on the crests.
 *
 * @param x - Coordinate along x.
 * @param y - Coordinate along y.
 * @param octaves - Number of octaves.
 * @param seed - Integer seed.
 * @returns The noise value.
 */
export function ridged(x: number, y: number, octaves: number, seed: number): number {
  let sum = 0
  let weight = 1
  let amplitude = 0.5
  let norm = 0
  let fx = x
  let fy = y
  for (let o = 0; o < octaves; o++) {
    let n = 1 - Math.abs(noise(fx, fy, seed + o * 31) * 1.4)
    n *= n * weight
    weight = Math.min(1, n * 1.8)
    sum += n * amplitude
    norm += amplitude
    amplitude *= 0.5
    const rx = fx * 1.7 - fy * 1.1
    fy = fx * 1.1 + fy * 1.7 + 3.1
    fx = rx - 1.7
  }
  return sum / norm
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
