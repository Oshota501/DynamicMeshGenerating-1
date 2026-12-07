/**
 * The wavy floor of the physics example: a shallow bowl from a height map, so balls gather in the
 * middle instead of rolling off, plus a long swell that lifts them and two smaller cross waves.
 * Plain data, shared by the page and `npm test`.
 */
import type { GridSurface, HeightProfile } from 'dynamic-mesh-generating'

/** Side length of the square floor in scene units. */
export const FLOOR_SIZE = 16

/** Grid of the floor mesh: 16 x 16 units, 256 x 256 cells. */
export const floorSurface: GridSurface = { orientation: 'xz', size: [FLOOR_SIZE, FLOOR_SIZE], segments: [256, 256] }

/** Height map samples per side. */
const MAP_RESOLUTION = 33

/**
 * Builds a bowl: flat in the middle, rising smoothly to `rim` at the edges.
 *
 * @param rim - Height at the edge of the floor.
 * @returns Row major samples.
 */
function bowl(rim: number): number[] {
  const samples: number[] = []
  for (let row = 0; row < MAP_RESOLUTION; row++) {
    for (let col = 0; col < MAP_RESOLUTION; col++) {
      const x = (col / (MAP_RESOLUTION - 1)) * 2 - 1
      const z = (row / (MAP_RESOLUTION - 1)) * 2 - 1
      const r = Math.min(Math.hypot(x, z), 1)
      const s = Math.max(0, (r - 0.35) / 0.65)
      samples.push(rim * s * s)
    }
  }
  return samples
}

/** Waves and bowl of the floor. */
export const floorProfile: HeightProfile = {
  waves: [
    // A long swell: the crest that lifts the balls and rolls them back as it passes.
    { amplitude: 0.45, wavelength: 9, direction: [1, 0], speed: 2.2 },
    { amplitude: 0.16, wavelength: 4.2, direction: [0.6, 0.8], speed: 1.4, phase: 1.1 },
    { amplitude: 0.08, wavelength: 2.6, direction: [-0.8, 0.6], speed: 1.1, phase: 0.4 },
  ],
  heightMap: {
    resolution: [MAP_RESOLUTION, MAP_RESOLUTION],
    origin: [-FLOOR_SIZE / 2, -FLOOR_SIZE / 2],
    size: [FLOOR_SIZE, FLOOR_SIZE],
    samples: bowl(1.6),
  },
}

/**
 * A small deterministic random number generator (mulberry32), so drops repeat for screenshots.
 *
 * @param seed - Any 32 bit integer.
 * @returns A function returning numbers in `[0, 1)`.
 */
export function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
