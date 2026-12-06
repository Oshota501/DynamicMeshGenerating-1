/**
 * Rolling hills. A height map is built on the CPU from noise and a few broad domes, and
 * `DynamicMeshGenerator` turns it into a grid whose vertices and normals are computed on the GPU.
 * The same samples are uploaded as a texture so that the grass can be planted exactly on the surface.
 *
 * @packageDocumentation
 */

import { DataTexture, FloatType, NearestFilter, RedFormat, RepeatWrapping, type Vector3, type WebGPURenderer } from 'three/webgpu'
import {
  Fn,
  cameraPosition,
  clamp,
  dot,
  float,
  floor,
  int,
  ivec2,
  length,
  max,
  min,
  mix,
  normalWorld,
  positionWorld,
  pow,
  smoothstep,
  textureLoad,
  vec2,
  vec3,
} from 'three/tsl'
import { DynamicMeshGenerator, type HeightMap } from 'dynamic-mesh-generating'
import { fractalNoise, smoothstep as smooth } from './noise.js'
import type { SceneLighting } from './lighting.js'
import { fbm2, valueNoise2, type TslNode } from './tsl.js'

/** Size of the terrain square in metres. */
export const TERRAIN_SIZE = 3600
/** Grid cells per side. */
export const TERRAIN_SEGMENTS = 1200

/**
 * A smooth dome, 1 at its centre.
 *
 * @param dx - Offset from the centre along x.
 * @param dz - Offset from the centre along z.
 * @param rx - Radius along x.
 * @param rz - Radius along z.
 * @returns Height factor from 0 to 1.
 */
function dome(dx: number, dz: number, rx: number, rz: number): number {
  return Math.exp(-((dx * dx) / (rx * rx) + (dz * dz) / (rz * rz)))
}

/**
 * Terrain height in metres at a world position. The camera stands near the origin and looks
 * toward `-z`, at a broad hill whose crest forms the horizon.
 *
 * @param x - World x in metres.
 * @param z - World z in metres.
 * @returns Height in metres.
 */
export function terrainHeight(x: number, z: number): number {
  let h = 0
  h += 14 * fractalNoise(x / 950, z / 950, 3, 11)
  h += 3.2 * fractalNoise(x / 170, z / 170, 3, 23)
  h += 0.45 * fractalNoise(x / 31, z / 31, 2, 37)
  // The main hill ahead, slightly right of centre, and a softer shoulder behind it on the left.
  h += 30 * dome(x - 40, z + 250, 230, 150)
  h += 26 * dome(x + 470, z + 700, 420, 260)
  h += 18 * dome(x - 620, z + 980, 360, 300)
  // A ring of distant hills closes the horizon so the edge of the grid is never seen.
  const r = Math.hypot(x, z * 0.92)
  h += 125 * smooth(1050, 1700, r) * (0.6 + 0.4 * fractalNoise(x / 520, z / 520, 2, 51))
  return h
}

/**
 * Builds a height map whose samples sit half a cell outside the grid vertices, so that every grid
 * vertex lies at the centre of a map cell and its analytic normal uses a centred difference.
 *
 * @returns The height map covering the whole terrain.
 */
function buildHeightMap(): HeightMap {
  const cell = TERRAIN_SIZE / TERRAIN_SEGMENTS
  const n = TERRAIN_SEGMENTS + 2
  const origin = -TERRAIN_SIZE / 2 - cell / 2
  const samples = new Array<number>(n * n)
  for (let row = 0; row < n; row++) {
    const z = origin + row * cell
    for (let col = 0; col < n; col++) {
      samples[row * n + col] = terrainHeight(origin + col * cell, z)
    }
  }
  return { resolution: [n, n], origin: [origin, origin], size: [(n - 1) * cell, (n - 1) * cell], samples }
}

/**
 * The terrain mesh and helpers to sample its height on the CPU and the GPU.
 */
export class Terrain {
  /** GPU generated terrain mesh. */
  readonly mesh: DynamicMeshGenerator
  /** The height map given to the library. */
  readonly heightMap: HeightMap
  /** Height samples as a float texture for the grass shaders. */
  readonly texture: DataTexture

  /**
   * Builds the height map and the mesh. Call {@link Terrain.shade} afterwards to set its material.
   *
   * @param renderer - Initialised WebGPU renderer.
   */
  constructor(renderer: WebGPURenderer) {
    this.heightMap = buildHeightMap()
    this.mesh = new DynamicMeshGenerator({
      renderer,
      surface: { orientation: 'xz', size: [TERRAIN_SIZE, TERRAIN_SIZE], segments: [TERRAIN_SEGMENTS, TERRAIN_SEGMENTS] },
      profile: { waves: [], heightMap: this.heightMap },
      color: 0xffffff,
    })
    const [cols, rows] = this.heightMap.resolution
    this.texture = new DataTexture(new Float32Array(this.heightMap.samples), cols, rows, RedFormat, FloatType)
    this.texture.magFilter = NearestFilter
    this.texture.minFilter = NearestFilter
    this.texture.generateMipmaps = false
    this.texture.needsUpdate = true
  }

  /**
   * Bilinear height on the CPU, matching the library's interpolation.
   *
   * @param x - World x in metres.
   * @param z - World z in metres.
   * @returns Height in metres.
   */
  heightAt(x: number, z: number): number {
    const { origin, size, resolution, samples } = this.heightMap
    const [cols, rows] = resolution
    const fx = Math.min(Math.max(((x - origin[0]) / size[0]) * (cols - 1), 0), cols - 1)
    const fz = Math.min(Math.max(((z - origin[1]) / size[1]) * (rows - 1), 0), rows - 1)
    const x0 = Math.min(Math.floor(fx), cols - 2)
    const z0 = Math.min(Math.floor(fz), rows - 2)
    const tx = fx - x0
    const tz = fz - z0
    const s = (c: number, r: number): number => samples[r * cols + c] ?? 0
    const a = s(x0, z0) + (s(x0 + 1, z0) - s(x0, z0)) * tx
    const b = s(x0, z0 + 1) + (s(x0 + 1, z0 + 1) - s(x0, z0 + 1)) * tx
    return a + (b - a) * tz
  }

  /**
   * The skyline seen from a fixed eye point: for each direction around the vertical axis, the sine of
   * the highest elevation at which hills or grass blades are seen, lowered by a small margin. The
   * sky shader skips the cloud march below it, since the ground covers those pixels.
   *
   * @param eye - Eye position; the skyline is only valid while the camera stays there.
   * @param bins - Directions sampled around the vertical axis.
   * @returns A `bins × 1` float texture indexed by `atan(x, -z) / 2π + 0.5`.
   */
  skyline(eye: Vector3, bins = 2048): DataTexture {
    const half = TERRAIN_SIZE / 2
    const raw = new Float32Array(bins)
    for (let i = 0; i < bins; i++) {
      const azimuth = ((i + 0.5) / bins - 0.5) * Math.PI * 2
      const dx = Math.sin(azimuth)
      const dz = -Math.cos(azimuth)
      let highest = -Math.PI / 2
      for (let r = 0.5; ; r = r * 1.008 + 0.2) {
        const x = eye.x + dx * r
        const z = eye.z + dz * r
        if (Math.abs(x) > half || Math.abs(z) > half) break
        // Grass blades, at most about 0.8 m tall, are drawn up to about 90 m away.
        const top = this.heightAt(x, z) + (r < 100 ? 0.9 : 0)
        highest = Math.max(highest, Math.atan2(top - eye.y, r))
      }
      raw[i] = highest
    }
    // Each texel covers its neighbours too, so that no hill top falls between two samples.
    const data = new Float32Array(bins)
    for (let i = 0; i < bins; i++) {
      const lowest = Math.min(raw[(i + bins - 1) % bins] ?? 0, raw[i] ?? 0, raw[(i + 1) % bins] ?? 0)
      data[i] = Math.sin(lowest - 0.004)
    }
    const texture = new DataTexture(data, bins, 1, RedFormat, FloatType)
    texture.magFilter = NearestFilter
    texture.minFilter = NearestFilter
    texture.wrapS = RepeatWrapping
    texture.generateMipmaps = false
    texture.needsUpdate = true
    return texture
  }

  /**
   * TSL function `vec2 xz → float height` that reads the height texture with the same bilinear rule.
   *
   * @returns The TSL function node.
   */
  heightNode(): TslNode {
    const { origin, size, resolution } = this.heightMap
    const [cols, rows] = resolution
    const tex = this.texture
    return Fn(([xz]: TslNode[]) => {
      const f = clamp(
        xz.sub(vec2(origin[0], origin[1])).div(vec2(size[0], size[1])).mul(vec2(cols - 1, rows - 1)),
        vec2(0),
        vec2(cols - 1, rows - 1),
      ).toVar()
      const i = min(floor(f), vec2(cols - 2, rows - 2)).toVar()
      const t = f.sub(i).toVar()
      const ix = int(i.x)
      const iz = int(i.y)
      const s00 = textureLoad(tex, ivec2(ix, iz)).x
      const s10 = textureLoad(tex, ivec2(ix.add(1), iz)).x
      const s01 = textureLoad(tex, ivec2(ix, iz.add(1))).x
      const s11 = textureLoad(tex, ivec2(ix.add(1), iz.add(1))).x
      return mix(mix(s00, s10, t.x), mix(s01, s11, t.x), t.y)
    })
  }

  /**
   * Sets the terrain material: a grass canopy seen from a distance, lit by the sun and the sky,
   * with cloud shadows, travelling wind gusts and aerial perspective.
   *
   * @param lighting - Shared lighting terms.
   */
  shade(lighting: SceneLighting): void {
    const material = this.mesh.material
    const sun = lighting.atmosphere.sunDirectionNode
    material.lights = false
    material.roughness = 1
    material.metalness = 0
    material.colorNode = Fn(() => {
      const p = positionWorld.toVar()
      const n = normalWorld.toVar()
      const toCamera = cameraPosition.sub(p)
      const dist = length(toCamera).toVar()
      const v = toCamera.div(dist).toVar()
      const xz = p.xz
      // Colour patches at several scales: lush, yellowish and darker blue-green grass.
      const large = fbm2(xz.div(210)).toVar()
      const mid = fbm2(xz.div(37).add(vec2(13.1, -7.7))).toVar()
      const fine = valueNoise2(xz.div(4.3)).toVar()
      const clumps = fbm2(xz.div(11).add(vec2(-31.7, 5.3))).toVar()
      const lush = vec3(0.052, 0.125, 0.018)
      const yellow = vec3(0.12, 0.165, 0.03)
      const deep = vec3(0.03, 0.085, 0.022)
      const albedo = mix(mix(deep, lush, smoothstep(0.2, 0.55, mid)), yellow, smoothstep(0.45, 0.85, large).mul(0.75))
        .mul(fine.mul(0.25).add(0.88))
        .mul(smoothstep(0.2, 0.8, clumps).mul(0.4).add(0.78))
        .toVar()
      // Wind bends the blades and shows their lighter sides: bright bands drift across the hills.
      const gust = lighting.gust(xz)
      albedo.mulAssign(gust.mul(0.16).add(0.94))
      const ndl = dot(n, sun)
      // Grass canopies scatter some light past the terminator.
      const diffuse = max(ndl.add(0.18).div(1.18), 0)
      const ndv = max(dot(n, v), 0)
      // Grazing views see blade tips lit by the sun; backscatter brightens the anti-solar direction.
      const sheen = pow(float(1).sub(ndv), 3).mul(0.22)
      const hotspot = pow(max(dot(v, sun), 0), 6).mul(0.22)
      const direct = lighting.sunAt(p).mul(diffuse.mul(hotspot.add(1)).add(sheen.mul(max(ndl, 0))))
      const ambient = lighting.skyAt(n).mul(0.85)
      // Near the camera the ground is seen between blades, so it is darker than the canopy top; far
      // away the shaded lower parts of the blades still darken the canopy a little.
      const canopy = mix(0.3, 0.74, smoothstep(3, 70, dist))
      const radiance = albedo.div(Math.PI).mul(direct.add(ambient)).mul(canopy)
      return lighting.aerial(radiance, p)
    })()
  }

  /** Frees the mesh and the height texture. */
  dispose(): void {
    this.mesh.dispose()
    this.texture.dispose()
  }
}
