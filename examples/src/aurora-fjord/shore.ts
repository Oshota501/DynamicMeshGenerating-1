/**
 * The near shore: the snowy bank the viewer stands on, the rocky islet that carries the fishing
 * cabins, and a few skerries in the fjord. Like the mountains, it is a static height field mesh with
 * a baked light texture; its snow also catches the warm light of the cabin windows.
 *
 * @packageDocumentation
 */
import type { DataTexture, Vector3, WebGPURenderer } from 'three/webgpu'
import { DynamicMeshGenerator } from 'dynamic-mesh-generating'
import { bakeLight, sampleFootprint, toHeightMap, type Footprint, type HeightGrid, type LightBake } from './bake.js'
import { MOON } from './lighting.js'
import { fbm, ridged, smoothstep } from './noise.js'
import { bakeTexture, snowColor } from './snow.js'

/** An islet: centre, half extents of its ellipse, rotation and height, all in metres. */
interface Islet {
  /** World x of the centre. */
  readonly x: number
  /** World z of the centre. */
  readonly z: number
  /** Half extent along its long axis. */
  readonly a: number
  /** Half extent along its short axis. */
  readonly b: number
  /** Rotation of the long axis from world x, in radians. */
  readonly turn: number
  /** Height of the top above the water. */
  readonly h: number
}

/** Where the fishing cabins stand: a low rocky islet to the right of the view. */
export const CABIN_ISLET: Islet = { x: 122, z: -252, a: 52, b: 30, turn: 0.12, h: 6.5 }

/** The cabin islet and the skerries scattered over the fjord. */
const ISLETS: readonly Islet[] = [
  CABIN_ISLET,
  { x: 190, z: -228, a: 22, b: 12, turn: -0.3, h: 3.2 },
  { x: -46, z: -178, a: 10, b: 6, turn: 0.5, h: 1.4 },
  { x: 32, z: -118, a: 4, b: 3, turn: 0.2, h: 0.7 },
  { x: -118, z: -350, a: 26, b: 15, turn: -0.2, h: 4.5 },
  { x: 12, z: -405, a: 14, b: 8, turn: 0.4, h: 2.4 },
  { x: 260, z: -360, a: 30, b: 18, turn: 0.1, h: 5 },
]

/**
 * World x of the edge of the bank the viewer stands on, at a world z. Land lies at smaller x.
 *
 * @param z - World z.
 * @returns The x coordinate of the water line.
 */
export function bankEdge(z: number): number {
  return 2.4 + 0.92 * z - 0.0005 * z * z + 3.5 * fbm(z / 26, 1.7, 3, 61)
}

/**
 * Height of the bank the viewer stands on: a rocky step at the water line, then snow drifts
 * rising inland. Negative offshore.
 *
 * @param x - World x.
 * @param z - World z.
 * @returns The height in metres.
 */
export function bankHeight(x: number, z: number): number {
  const inland = bankEdge(z) - x
  if (inland <= 0) return Math.max(-6, inland * 0.35)
  const drifts = fbm(x / 7, z / 7, 4, 71) * smoothstep(0, 5, inland)
  // Rock outcrops break through the snow: steep-sided where the ridged noise is high.
  const outcrop = Math.max(0, ridged(x / 6, z / 6, 3, 17) - 0.55) * 4 * smoothstep(1, 6, inland)
  return 0.35 + 2.2 * smoothstep(0, 9, inland) + 0.08 * inland + 0.6 * drifts + outcrop
}

/**
 * Height of the islets, and of the bank beyond its own mesh, in metres above the water.
 *
 * @param x - World x.
 * @param z - World z.
 * @returns The height.
 */
export function isletHeight(x: number, z: number): number {
  let h = bankHeight(x, z)
  for (const islet of ISLETS) {
    const c = Math.cos(islet.turn)
    const s = Math.sin(islet.turn)
    const dx = x - islet.x
    const dz = z - islet.z
    const u = (dx * c + dz * s) / islet.a
    const v = (-dx * s + dz * c) / islet.b
    const r = Math.hypot(u, v) * (1 + 0.18 * fbm(x / 14, z / 14, 3, 83))
    if (r > 1.6) continue
    // Rounded rock: steep sides, a gently domed top with drifts.
    const top = islet.h * (1 - r * r * 0.55) + 0.12 * islet.h * fbm(x / 9, z / 9, 4, 71)
    const side = islet.h * smoothstep(1.12, 0.9, r)
    h = Math.max(h, Math.min(top, side + (1 - r) * 3))
  }
  return h
}

/** Where the islet mesh lies and how finely it is divided (1 m cells). */
export const ISLET_FOOTPRINT: Footprint = { x: 70, z: -270, size: [480, 340], segments: [480, 340] }

/**
 * Where the bank mesh lies and how finely it is divided (25 cm cells). Its north edge meets the
 * islet mesh, which carries the bank on beyond it, at z = -100.
 */
export const BANK_FOOTPRINT: Footprint = { x: -50, z: -37.5, size: [130, 125], segments: [520, 500] }

/** A static height field mesh and the light bake that other objects nearby reuse. */
export interface Ground {
  /** The static height field mesh. */
  readonly mesh: DynamicMeshGenerator
  /** Baked moon visibility, sky visibility, curvature and slope. */
  readonly bake: LightBake
  /** The bake as a texture. */
  readonly map: DataTexture
}

/**
 * Creates a static, snow-covered height field mesh with its light bake.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @param footprint - Placement and resolution.
 * @param height - World height function.
 * @param range - Shadow range in metres.
 * @param lamps - Windows whose warm light falls on the snow nearby.
 * @param ripples - Whether the wind has carved ripples into the snow (seen up close only).
 * @returns The mesh and its bake.
 */
function createGround(
  renderer: WebGPURenderer,
  footprint: Footprint,
  height: (x: number, z: number) => number,
  range: number,
  lamps: readonly Vector3[],
  ripples: boolean,
): Ground {
  const grid: HeightGrid = sampleFootprint(footprint, height)
  const cell = grid.spacing
  const bake = bakeLight(grid, {
    light: MOON, stride: 2, shadowRange: range, sharpness: 8, skyRange: range / 3,
    curvatureRadius: Math.max(1.5, cell * 2), curvatureScale: 0.35,
  })
  const mesh = new DynamicMeshGenerator({
    renderer,
    surface: { orientation: 'xz', size: [footprint.size[0], footprint.size[1]], segments: [footprint.segments[0], footprint.segments[1]] },
    profile: { waves: [], heightMap: toHeightMap(grid, footprint) },
  })
  mesh.position.set(footprint.x, 0, footprint.z)
  const map = bakeTexture(bake)
  mesh.material.lights = false
  mesh.material.colorNode = snowColor({
    bake, map, scale: 40, steepness: 0.5, hollows: 0.25, glitter: true,
    bump: 2.5, bumpSlope: 0.3, lamps, surface: mesh, crest: Math.max(1, cell * 3), ripples,
  })
  mesh.tick(0)
  return { mesh, bake, map }
}

/**
 * Creates the islets with the cabins' rock.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @param lamps - Windows whose warm light falls on the snow nearby.
 * @returns The mesh and its bake.
 */
export function createIslets(renderer: WebGPURenderer, lamps: readonly Vector3[]): Ground {
  return createGround(renderer, ISLET_FOOTPRINT, isletHeight, 120, lamps, false)
}

/**
 * Creates the bank the viewer stands on.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @returns The mesh and its bake.
 */
export function createBank(renderer: WebGPURenderer): Ground {
  return createGround(renderer, BANK_FOOTPRINT, bankHeight, 40, [], true)
}
