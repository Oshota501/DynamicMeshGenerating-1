/**
 * The mountain wall across the fjord: steep, snow-covered peaks with sharp aretes, rising straight
 * out of the water, and a higher range behind them. The height map is built on the CPU, turned into
 * a static `DynamicMeshGenerator` (one compute dispatch at start-up), and lit with a baked moon
 * shadow and sky visibility texture.
 *
 * @packageDocumentation
 */
import type { WebGPURenderer } from 'three/webgpu'
import { DynamicMeshGenerator } from 'dynamic-mesh-generating'
import { fbm, ridged, smoothstep } from './noise.js'
import { bakeLight, sampleFootprint, toHeightMap, type Footprint, type HeightGrid } from './bake.js'
import { MOON } from './lighting.js'
import { bakeTexture, snowColor } from './snow.js'

/** A summit: position, height, footprint radius, number of aretes and their rotation. */
interface Peak {
  /** World x of the summit. */
  readonly x: number
  /** World z of the summit. */
  readonly z: number
  /** Height in metres. */
  readonly h: number
  /** Radius of the base in metres. */
  readonly r: number
  /** Number of ridges running down from the summit. */
  readonly ridges: number
  /** Rotation of the ridges in radians. */
  readonly turn: number
}

/** Summits of the front range (about 3 km away) and of the higher range behind it. */
const PEAKS: readonly Peak[] = [
  { x: -760, z: -2650, h: 1000, r: 1050, ridges: 3, turn: 0.45 },
  { x: -1650, z: -2750, h: 760, r: 1000, ridges: 4, turn: 1.7 },
  { x: -2500, z: -2350, h: 560, r: 900, ridges: 3, turn: 2.6 },
  { x: -3500, z: -2900, h: 640, r: 1200, ridges: 3, turn: 1 },
  { x: 150, z: -3300, h: 380, r: 750, ridges: 3, turn: 0.2 },
  { x: 780, z: -3000, h: 820, r: 1000, ridges: 4, turn: 0.9 },
  { x: 1150, z: -2850, h: 740, r: 700, ridges: 3, turn: 2.2 },
  { x: 1750, z: -2600, h: 620, r: 950, ridges: 3, turn: 1.3 },
  { x: 2600, z: -2300, h: 500, r: 900, ridges: 4, turn: 0.1 },
  { x: 3600, z: -2800, h: 600, r: 1200, ridges: 3, turn: 2.9 },
  { x: -300, z: -6500, h: 1180, r: 1900, ridges: 4, turn: 0.4 },
  { x: 1500, z: -7300, h: 1280, r: 2100, ridges: 3, turn: 1.8 },
  { x: -2400, z: -6000, h: 1000, r: 1800, ridges: 3, turn: 2.4 },
  { x: 3300, z: -6100, h: 1050, r: 1900, ridges: 4, turn: 0.7 },
  { x: -4600, z: -5700, h: 900, r: 1700, ridges: 3, turn: 1.2 },
]

/**
 * Height of one summit with ridges and gullies.
 *
 * @param x - World x.
 * @param z - World z.
 * @param p - The summit.
 * @returns Height in metres, zero outside its base.
 */
function summit(x: number, z: number, p: Peak): number {
  const dx = (x - p.x) / p.r
  const dz = (z - p.z) / p.r
  const d = Math.hypot(dx, dz)
  if (d >= 1.75) return 0
  const a = Math.atan2(dz, dx)
  const wobble = 0.6 * fbm(d * 2, a * 1.1, 2, p.ridges * 7)
  // Aretes: narrow ridges that reach further out than the faces between them.
  const arete = (0.5 + 0.5 * Math.cos(p.ridges * (a - p.turn) + wobble)) ** 8
  const reach = d * (1 - 0.42 * arete * smoothstep(0, 0.25, d))
  // A concave horn: steepest near the summit, flattening toward the base.
  const horn = Math.max(0, 1 - reach) ** 1.7
  // Couloirs: grooves that run down the faces, wandering a little, with rock ribs between them.
  const wander = 0.5 * fbm(d * 2.5, a * 0.7, 2, 29 + p.ridges)
  const couloir = (1 - Math.abs(fbm(a * 2.2 + wander, d * 0.6, 2, 19 + p.ridges))) ** 6
  const flank = smoothstep(0.06, 0.25, d) * (1 - smoothstep(0.65, 1, d))
  return p.h * horn * (1 - 0.1 * couloir * flank * (1 - arete))
}

/**
 * Smooth maximum, used to join neighbouring summits with curved saddles instead of sharp creases.
 *
 * @param a - First height.
 * @param b - Second height.
 * @param k - Blend width in metres.
 * @returns A value at least `max(a, b)`.
 */
function smoothMax(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k
  return Math.max(a, b) + h * h * k * 0.25
}

/**
 * World z of the far shore at a world x.
 *
 * @param x - World x.
 * @returns The shore line's z coordinate.
 */
export function farShore(x: number): number {
  return -2080 + 200 * Math.sin(x / 1400 + 0.6) + 140 * fbm(x / 900, 3.1, 3, 5)
}

/**
 * Height of the mountains at a world point, in metres above the water. Negative under the fjord.
 *
 * @param x - World x.
 * @param z - World z.
 * @returns The height.
 */
export function mountainHeight(x: number, z: number): number {
  // Warp the domain so the summits are not perfectly radial.
  const wx = x + 120 * fbm(x / 1800, z / 1800, 3, 3)
  const wz = z + 120 * fbm(x / 1800 + 7.1, z / 1800 - 3.3, 3, 4)
  let h = 0
  for (const p of PEAKS) h = smoothMax(h, summit(wx, wz, p), 70)
  // Crags: ridged noise whose relief grows with height.
  h *= 0.8 + 0.3 * ridged(wx / 520, wz / 520, 4, 11)
  h += (6 + 0.025 * h) * fbm(x / 110, z / 110, 3, 23)
  // The mountains taper into the water along the far shore, keeping their own relief.
  const inland = farShore(x) - z + 25 * fbm(x / 70, z / 70, 2, 41)
  if (inland <= 0) return Math.max(-40, inland * 0.8)
  return h * smoothstep(0, 320, inland) + Math.min(inland * 0.3, 3)
}

/** Where the mountain mesh lies and how finely it is divided (10 m cells). */
export const MOUNTAIN_FOOTPRINT: Footprint = { x: 0, z: -5100, size: [10400, 6800], segments: [1040, 680] }

/**
 * Samples the mountains on the mesh grid.
 *
 * @returns The height grid of {@link MOUNTAIN_FOOTPRINT}.
 */
export function mountainGrid(): HeightGrid {
  return sampleFootprint(MOUNTAIN_FOOTPRINT, mountainHeight)
}

/**
 * Creates the static mountain mesh with baked moonlight.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @returns The mesh, already generated.
 */
export function createMountains(renderer: WebGPURenderer): DynamicMeshGenerator {
  const footprint = MOUNTAIN_FOOTPRINT
  const grid = mountainGrid()
  const bake = bakeLight(grid, {
    light: MOON, stride: 3, shadowRange: 4500, sharpness: 9, skyRange: 1400,
    curvatureRadius: 30, curvatureScale: 0.012,
  })
  const mountains = new DynamicMeshGenerator({
    renderer,
    surface: { orientation: 'xz', size: [footprint.size[0], footprint.size[1]], segments: [footprint.segments[0], footprint.segments[1]] },
    profile: { waves: [], heightMap: toHeightMap(grid, footprint) },
  })
  mountains.position.set(footprint.x, 0, footprint.z)
  mountains.material.lights = false
  mountains.material.colorNode = snowColor({
    bake, map: bakeTexture(bake), scale: 900, steepness: 0.64, hollows: 0.45, glitter: false, bump: 90, bumpSlope: 0.3, softness: 0.13,
    surface: mountains, crest: 18,
  })
  mountains.tick(0)
  return mountains
}
