/**
 * The forest floor: a height map built on the CPU from noise, turned into a GPU-generated grid by
 * `DynamicMeshGenerator`. The trees read the same heights on the GPU with `sampleHeight()`.
 *
 * @packageDocumentation
 */

import { color, mix, positionLocal, smoothstep } from 'three/tsl'
import type { WebGPURenderer } from 'three/webgpu'
import { DynamicMeshGenerator, type HeightMap } from 'dynamic-mesh-generating'
import { fractalNoise, smoothstep as smooth } from '../grassland/noise.js'

/** Side of the terrain square in metres. */
export const TERRAIN_SIZE = 480
/** Grid cells per side. */
export const TERRAIN_SEGMENTS = 300

/**
 * Terrain height in metres. A broad valley runs along x; the ground rises towards `-z`, behind the
 * starting view, and a ring of hills hides the edge of the grid.
 *
 * @param x - World x in metres.
 * @param z - World z in metres.
 * @returns Height in metres.
 */
export function forestHeight(x: number, z: number): number {
  let h = 0
  h += 16 * fractalNoise(x / 190, z / 190, 4, 3)
  h += 3.5 * fractalNoise(x / 45, z / 45, 3, 17)
  // Slope up towards the back of the view, a shallow valley floor in front.
  h += 34 * smooth(10, -170, z)
  h -= 5 * Math.exp(-(((z - 25) / 38) ** 2))
  // Hills that close the horizon.
  h += 30 * smooth(150, 240, Math.hypot(x, z))
  return h
}

/**
 * Builds a height map whose samples sit half a cell outside the grid vertices, so every vertex sits
 * at the centre of a map cell.
 *
 * @returns The map covering the whole terrain.
 */
function buildHeightMap(): HeightMap {
  const cell = TERRAIN_SIZE / TERRAIN_SEGMENTS
  const n = TERRAIN_SEGMENTS + 2
  const origin = -TERRAIN_SIZE / 2 - cell / 2
  const samples = new Array<number>(n * n)
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) samples[row * n + col] = forestHeight(origin + col * cell, origin + row * cell)
  }
  return { resolution: [n, n], origin: [origin, origin], size: [(n - 1) * cell, (n - 1) * cell], samples }
}

/**
 * Slope of the analytic terrain at a point, as `1 - normal.y`.
 *
 * @param x - World x in metres.
 * @param z - World z in metres.
 * @returns 0 on flat ground, growing with steepness.
 */
export function forestSlope(x: number, z: number): number {
  const e = 0.75
  const dx = (forestHeight(x + e, z) - forestHeight(x - e, z)) / (2 * e)
  const dz = (forestHeight(x, z + e) - forestHeight(x, z - e)) / (2 * e)
  return 1 - 1 / Math.hypot(dx, 1, dz)
}

/**
 * Creates the terrain mesh with a material that shades by height and slope, using the library's
 * own height function on the GPU.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @returns The terrain mesh.
 */
export function createTerrain(renderer: WebGPURenderer): DynamicMeshGenerator {
  const terrain = new DynamicMeshGenerator({
    renderer,
    surface: { orientation: 'xz', size: [TERRAIN_SIZE, TERRAIN_SIZE], segments: [TERRAIN_SEGMENTS, TERRAIN_SEGMENTS] },
    profile: { waves: [], heightMap: buildHeightMap() },
  })
  const material = terrain.material
  material.roughness = 0.95
  const { height, normal } = terrain.sampleHeight(positionLocal.x, positionLocal.z)
  const slope = normal.y.oneMinus()
  const meadow = mix(color(0x3d5a1f), color(0x55702a), smoothstep(-4, 18, height))
  const moss = mix(meadow, color(0x2f4119), smoothstep(30, 60, height))
  const soil = color(0x5a4630)
  material.colorNode = mix(moss, soil, smoothstep(0.22, 0.45, slope))
  terrain.receiveShadow = true
  return terrain
}
