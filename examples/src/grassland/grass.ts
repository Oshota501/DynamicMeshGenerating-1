/**
 * Instanced grass blades around the camera. Each level of detail is one instanced draw of a curved
 * blade strip; blade positions, shapes, wind bending and colours are derived on the GPU from a hash
 * of the world cell, so the meadow stays put while the camera turns.
 *
 * @packageDocumentation
 */

import {
  BufferAttribute,
  DoubleSide,
  Group,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  Sphere,
  Vector3,
  type Camera,
} from 'three/webgpu'
import {
  Fn,
  cameraPosition,
  cos,
  cross,
  dot,
  faceDirection,
  float,
  instanceIndex,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  positionWorld,
  pow,
  select,
  sin,
  smoothstep,
  uniform,
  varyingProperty,
  vec2,
  vec3,
} from 'three/tsl'
import type { SceneLighting } from './lighting.js'
import type { Terrain } from './terrain.js'
import { fbm2, hash42, type TslNode } from './tsl.js'

/** One ring of grass blades. */
export interface GrassLevel {
  /** Cell spacing in metres; one blade per cell. */
  readonly cell: number
  /** Cells per side of the square instance grid. */
  readonly grid: number
  /** Segments along each blade. */
  readonly segments: number
  /** Blade width multiplier compensating for the lower density. */
  readonly widthScale: number
  /** Distances in metres over which blades fade in, or `null` from the camera on. */
  readonly fadeIn: readonly [number, number] | null
  /** Distances in metres over which blades fade out. */
  readonly fadeOut: readonly [number, number]
  /** Shift of the grid centre along the view direction in metres, so fewer blades fall behind the camera. */
  readonly forward: number
}

/** Default levels: dense blades close by, sparser and wider blades further away. */
export const GRASS_LEVELS: readonly GrassLevel[] = [
  { cell: 0.045, grid: 420, segments: 7, widthScale: 1, fadeIn: null, fadeOut: [7.5, 10.5], forward: 6 },
  { cell: 0.11, grid: 470, segments: 5, widthScale: 2, fadeIn: [7, 10], fadeOut: [22, 30], forward: 18 },
  { cell: 0.26, grid: 460, segments: 3, widthScale: 4.2, fadeIn: [20, 28], fadeOut: [62, 88], forward: 48 },
]

/**
 * Builds the shared blade strip: two vertices per level (`x = ±1` across, `y = t` along) and a tip vertex.
 *
 * @param segments - Segments along the blade.
 * @param instances - Instance count.
 * @returns The instanced geometry.
 */
function bladeGeometry(segments: number, instances: number): InstancedBufferGeometry {
  const positions: number[] = []
  for (let k = 0; k < segments; k++) {
    const t = k / segments
    positions.push(-1, t, 0, 1, t, 0)
  }
  positions.push(0, 1, 0)
  const index: number[] = []
  for (let k = 0; k < segments - 1; k++) {
    const a = 2 * k
    index.push(a, a + 1, a + 3, a, a + 3, a + 2)
  }
  const last = 2 * (segments - 1)
  index.push(last, last + 1, 2 * segments)
  const geometry = new InstancedBufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setIndex(index)
  geometry.instanceCount = instances
  geometry.boundingSphere = new Sphere(new Vector3(), 1e5)
  return geometry
}

/**
 * The meadow: one instanced mesh per {@link GrassLevel}.
 */
export class Meadow extends Group {
  /** Per level grid origin uniforms (world cell index of the first instance). */
  private readonly origins: { level: GrassLevel; origin: TslNode }[] = []

  /**
   * Creates the blade meshes.
   *
   * @param terrain - Terrain to plant on.
   * @param lighting - Shared lighting terms.
   * @param levels - Levels of detail.
   */
  constructor(terrain: Terrain, lighting: SceneLighting, levels: readonly GrassLevel[] = GRASS_LEVELS) {
    super()
    // The library evaluates the terrain's own height map in the grass vertex shader.
    const heightAt = (xz: TslNode): TslNode => terrain.heightNode(xz)
    for (const level of levels) {
      const origin = uniform(vec2(0, 0))
      this.origins.push({ level, origin })
      const mesh = new Mesh(bladeGeometry(level.segments, level.grid * level.grid), this.material(level, origin, heightAt, lighting))
      mesh.frustumCulled = false
      this.add(mesh)
    }
  }

  /**
   * Moves the instance grids with the camera. Call once per frame before rendering.
   *
   * @param camera - The rendering camera.
   */
  update(camera: Camera): void {
    const forward = new Vector3()
    camera.getWorldDirection(forward)
    const flat = Math.hypot(forward.x, forward.z) || 1
    for (const { level, origin } of this.origins) {
      const cx = camera.position.x + (forward.x / flat) * level.forward
      const cz = camera.position.z + (forward.z / flat) * level.forward
      origin.value.set(Math.floor(cx / level.cell) - level.grid / 2, Math.floor(cz / level.cell) - level.grid / 2)
    }
  }

  /**
   * Builds the material of one level: vertex placement, bending and shading.
   *
   * @param level - Level of detail.
   * @param origin - Grid origin uniform.
   * @param heightAt - TSL terrain height function.
   * @param lighting - Shared lighting terms.
   * @returns The material.
   */
  private material(level: GrassLevel, origin: TslNode, heightAt: TslNode, lighting: SceneLighting): MeshBasicNodeMaterial {
    const material = new MeshBasicNodeMaterial({ side: DoubleSide })
    material.lights = false
    const vNormal = varyingProperty('vec3', 'grassNormal')
    const vColor = varyingProperty('vec3', 'grassColor')
    const vT = varyingProperty('float', 'grassT')
    const vSun = varyingProperty('float', 'grassSun')
    const grid = level.grid

    material.positionNode = Fn(() => {
      const local = positionGeometry
      const side = local.x
      const t = local.y
      const ix = float(instanceIndex.mod(grid))
      const iz = float(instanceIndex.div(grid))
      const cell = origin.add(vec2(ix, iz)).toVar()
      const r = hash42(cell).toVar()
      const r2 = hash42(cell.add(vec2(91.7, 37.3))).toVar()
      const baseXZ = cell.add(r.xy).mul(level.cell).toVar()
      const dist = length(baseXZ.sub(cameraPosition.xz)).toVar()
      let presence: TslNode = float(1).sub(smoothstep(level.fadeOut[0], level.fadeOut[1], dist))
      if (level.fadeIn) presence = presence.mul(smoothstep(level.fadeIn[0], level.fadeIn[1], dist))
      const keep = r.z.lessThan(presence)
      const ground = heightAt(baseXZ)
      const base = vec3(baseXZ.x, ground, baseXZ.y).toVar()

      // Patches of taller and shorter grass.
      const patch = fbm2(baseXZ.div(7.5)).toVar()
      const height = mix(0.2, 0.62, r.w).mul(mix(0.55, 1.3, patch)).toVar()
      const width = mix(0.0035, 0.0075, r2.z).mul(level.widthScale)

      // Wind: travelling gusts plus a per blade flutter.
      const windDir = lighting.windDirection
      const gust = lighting.gust(baseXZ).toVar()
      const phase = dot(baseXZ, windDir).mul(0.45).add(r.w.mul(6.283))
      const flutter = sin(lighting.time.mul(r2.w.mul(1.3).add(1.7)).sub(phase))
      const bend = float(0.12)
        .add(r2.y.mul(0.32))
        .add(lighting.windStrength.mul(gust.mul(0.95).add(flutter.mul(gust.mul(0.16).add(0.06)))))
        .clamp(0, 1.35)
        .toVar()
      const leanAngle = r2.x.mul(6.283)
      const lean = vec2(cos(leanAngle), sin(leanAngle))
      const bendDir = normalize(mix(lean, windDir, gust.mul(0.85).add(0.25).clamp(0, 1))).toVar()
      const bend3 = vec3(bendDir.x, 0, bendDir.y)

      // Quadratic Bezier from the root to the tip; the control point keeps the lower blade upright.
      const tipOffset = bend3.mul(sin(bend)).add(vec3(0, cos(bend), 0)).mul(height)
      const p1 = base.add(vec3(0, height.mul(0.6), 0)).add(bend3.mul(height.mul(bend).mul(0.12)))
      const p2 = base.add(tipOffset)
      const u = float(1).sub(t)
      const spine = base.mul(u.mul(u)).add(p1.mul(u.mul(t).mul(2))).add(p2.mul(t.mul(t)))
      const tangent = normalize(p1.sub(base).mul(u.mul(2)).add(p2.sub(p1).mul(t.mul(2)))).toVar()
      const facing = r.x.mul(6.283).add(r2.y.mul(3.0))
      const across0 = vec3(cos(facing), 0, sin(facing))
      const across = normalize(across0.sub(tangent.mul(dot(across0, tangent)))).toVar()
      const halfWidth = width.mul(pow(u, 0.75)).mul(0.5)
      const position = spine.add(across.mul(side.mul(halfWidth)))
      const normal = normalize(cross(across, tangent)).toVar()
      // Rounded cross section: tilt the normal toward the blade edges.
      vNormal.assign(normalize(normal.add(across.mul(side.mul(0.4)))))
      vT.assign(t)

      // Colour: lush to yellowish greens, darker blue-green patches, some dry tips.
      const tone = fbm2(baseXZ.div(16).add(vec2(5.1, 2.3))).toVar()
      const lush = vec3(0.05, 0.135, 0.017)
      const yellow = vec3(0.13, 0.19, 0.03)
      const blue = vec3(0.03, 0.095, 0.03)
      const tint = mix(mix(blue, lush, smoothstep(0.15, 0.55, r2.w)), yellow, smoothstep(0.45, 0.8, tone).mul(r.y.mul(0.6).add(0.4)))
      const dry = smoothstep(0.88, 0.97, r2.x).mul(smoothstep(0.55, 1, t))
      vColor.assign(mix(tint, vec3(0.3, 0.27, 0.11), dry).mul(r.z.mul(0.3).add(0.82)))
      vSun.assign(lighting.clouds.shadow(base))

      return select(keep, position, base)
    })()

    const sunDir = lighting.atmosphere.sunDirectionNode
    material.colorNode = Fn(() => {
      const n = normalize(vNormal).mul(faceDirection).toVar()
      const p = positionWorld
      const v = normalize(cameraPosition.sub(p)).toVar()
      const albedo = vColor
      const t = vT
      const ndl = dot(n, sunDir).toVar()
      // Light low in the canopy is blocked by neighbouring blades.
      const occlusion = mix(0.12, 1, pow(t, 0.9)).toVar()
      const sunVisible = mix(0.22, 1, smoothstep(0.05, 0.9, t)).mul(vSun)
      const diffuse = max(ndl, 0)
      // Thin blades transmit yellow-green light when lit from behind.
      const transmit = max(ndl.negate(), 0).mul(0.55)
      const transColor = albedo.mul(vec3(1.25, 1.35, 0.55))
      // Waxy blade surface: a soft GGX highlight.
      const h = normalize(sunDir.add(v))
      const ndh = max(dot(n, h), 0)
      const alpha = float(0.42 * 0.42)
      const denom = ndh.mul(ndh).mul(alpha.sub(1)).add(1)
      const ggx = alpha.div(denom.mul(denom).mul(Math.PI))
      const fresnel = float(0.04).add(pow(float(1).sub(max(dot(h, v), 0)), 5).mul(0.96))
      const specular = ggx.mul(fresnel).mul(0.25).mul(diffuse)
      const sunE = lighting.atmosphere.sunIrradianceNode.mul(sunVisible)
      const direct = sunE.mul(albedo.div(Math.PI).mul(diffuse).add(transColor.div(Math.PI).mul(transmit)).add(specular))
      const ambient = lighting.skyAt(n).mul(albedo.div(Math.PI)).mul(occlusion)
      return lighting.aerial(direct.add(ambient), p)
    })()
    return material
  }
}
