/**
 * The fjord: a calm swell on two `DynamicMeshGenerator` wave meshes and a planar reflection.
 *
 * A fine mesh (40 cm cells) covers the water in front of the viewer, where the swell visibly rises
 * and falls against the boulders, and a coarse mesh covers the rest of the fjord up to the far
 * shore. Both evaluate one wave field in world coordinates: each mesh's wave phases are shifted by
 * its own position, so the surfaces meet without a seam. The far mesh discards the rectangle the
 * fine mesh covers.
 *
 * Normals are read per pixel with `sampleHeight()`, the same function that moves the vertices,
 * and distort the reflection drawn from a camera mirrored in the water plane. The wave normals fade
 * with distance before the waves become smaller than a pixel, which would make them shimmer.
 *
 * @packageDocumentation
 */
import { HalfFloatType, PerspectiveCamera, RenderTarget, Vector2, Vector3, type Scene, type WebGPURenderer } from 'three/webgpu'
import {
  Discard, Fn, If, cameraPosition, dot, float, max, mix, positionWorld, pow, screenUV, smoothstep, texture, vec2, vec3,
} from 'three/tsl'
import { DynamicMeshGenerator, type Wave } from 'dynamic-mesh-generating'
import { fbm2, valueNoise2, type TslNode } from '../grassland/tsl.js'
import { clock, mirrorPass, unit } from './lighting.js'
import { pixelAngle } from './sky.js'

/**
 * Wave field of the fjord in world coordinates. Speeds follow the deep water dispersion relation
 * `c = sqrt(g λ / 2π)`, so long swells outrun short ripples.
 */
export const FJORD_WAVES: readonly Wave[] = [
  { amplitude: 0.085, wavelength: 23, direction: unit(0.29, 0.957), speed: 5.99 },
  { amplitude: 0.012, wavelength: 8.7, direction: unit(-0.42, 0.9075), speed: 3.68, phase: 1.3 },
  { amplitude: 0.004, wavelength: 3.1, direction: unit(0.7071, 0.7071), speed: 2.2, phase: 2.9 },
  { amplitude: 0.0016, wavelength: 1.35, direction: unit(-0.2, 0.9798), speed: 1.45, phase: 0.6 },
]

/**
 * Re-expresses world-space waves for a mesh centred at `(x, z)`, whose height function is
 * evaluated in local coordinates `(u, v) = (worldX - x, worldZ - z)`.
 *
 * @param waves - Waves in world coordinates.
 * @param x - World x of the mesh centre.
 * @param z - World z of the mesh centre.
 * @returns Waves with shifted phases that give the same surface in world space.
 */
export function wavesAt(waves: readonly Wave[], x: number, z: number): Wave[] {
  return waves.map(w => ({
    ...w,
    phase: (w.phase ?? 0) + (2 * Math.PI / w.wavelength) * (w.direction[0] * x + w.direction[1] * z),
  }))
}

/** World rectangle `[minX, minZ, maxX, maxZ]` covered by the fine wave mesh. */
export const NEAR_WATER: readonly [number, number, number, number] = [-130, -150, 70, 10]

/** Result of {@link createFjord}. */
export interface Fjord {
  /** The fine and the coarse wave meshes. */
  readonly meshes: readonly DynamicMeshGenerator[]
  /**
   * Moves the waves to time `t` and draws the reflection for the current camera. Call before
   * rendering the frame, after updating everything else that appears in the reflection.
   */
  readonly update: (t: number) => void
}

/**
 * Creates the water and its reflection pass.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @param scene - Scene drawn into the reflection.
 * @param camera - Main camera, mirrored for the reflection.
 * @returns The meshes and their per-frame update.
 */
export function createFjord(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera): Fjord {
  const [x0, z0, x1, z1] = NEAR_WATER
  const nearCentre = [(x0 + x1) / 2, (z0 + z1) / 2] as const
  const near = new DynamicMeshGenerator({
    renderer,
    surface: { orientation: 'xz', size: [x1 - x0, z1 - z0], segments: [500, 400] },
    profile: { waves: wavesAt(FJORD_WAVES, nearCentre[0], nearCentre[1]) },
  })
  near.position.set(nearCentre[0], 0, nearCentre[1])
  const far = new DynamicMeshGenerator({
    renderer,
    surface: { orientation: 'xz', size: [12000, 3000], segments: [600, 150] },
    profile: { waves: wavesAt(FJORD_WAVES, 0, -1480) },
  })
  far.position.set(0, 0, -1480)

  const reflection = new RenderTarget(1, 1, { type: HalfFloatType })
  const overscan = 0.86

  /**
   * Shades the water from the shared wave field.
   *
   * @param clip - Whether to discard the rectangle of the fine mesh.
   * @returns The colour node.
   */
  function waterColor(clip: boolean): TslNode {
    return Fn(() => {
      const p = positionWorld.toVar()
      if (clip) {
        If(p.x.greaterThan(x0).and(p.x.lessThan(x1)).and(p.z.greaterThan(z0)).and(p.z.lessThan(z1)), () => {
          Discard()
        })
      }
      const toEye = cameraPosition.sub(p).toVar()
      const distance = toEye.length().toVar()
      const view = toEye.div(distance).toVar()
      // Size of a pixel on the water: grows with the square of the distance at grazing angles.
      const footprint = distance.mul(pixelAngle).div(max(view.y, 0.004)).toVar()
      const sample = near.sampleHeight(p.x.sub(nearCentre[0]), p.z.sub(nearCentre[1]))
      const waves = sample.gradient.mul(smoothstep(1.6, 0.25, footprint))
      // Cat's paws: slow patches of wind ripples, and long streaks that stay visible far away.
      const q = p.xz.mul(vec2(0.55, 1.1)).add(vec2(clock.mul(0.15), clock.mul(0.4))).toVar()
      const patch = smoothstep(0.35, 0.75, fbm2(p.xz.mul(0.012).add(clock.mul(0.01))))
      const ripple = vec2(valueNoise2(q.mul(1.9)).sub(0.5), valueNoise2(q.mul(1.9).add(17.3)).sub(0.5))
        .mul(patch.mul(0.06).add(0.012)).mul(smoothstep(0.9, 0.08, footprint))
      const streak = fbm2(vec2(p.x.mul(0.0012), p.z.mul(0.03)).add(vec2(clock.mul(0.008), 0))).sub(0.5)
      const slope = waves.add(ripple).add(vec2(0, streak.mul(0.018).mul(smoothstep(30, 400, distance)))).toVar()

      const uv = vec2(screenUV.x, screenUV.y.oneMinus())
      const offset = slope.mul(vec2(0.12, -0.36)).mul(smoothstep(0.0, 0.3, view.y).mul(0.6).add(0.4))
      const reflected = texture(reflection.texture, uv.add(offset).sub(0.5).mul(overscan).add(0.5)).rgb

      const normal = vec3(slope.x.negate(), 1, slope.y.negate()).normalize()
      const cosine = max(dot(normal, view), 0)
      const fresnel = pow(cosine.oneMinus(), 5).mul(0.97).add(0.03)
      const reflectance = mix(float(0.3), float(1), fresnel)
      const body = vec3(0.0025, 0.007, 0.009)
      return mix(body, reflected.mul(vec3(0.9, 0.95, 0.97)), reflectance)
    })()
  }

  for (const [mesh, clip] of [[near, false], [far, true]] as const) {
    mesh.material.lights = false
    mesh.material.colorNode = waterColor(clip)
  }

  const mirror = new PerspectiveCamera()
  const direction = new Vector3()
  const size = new Vector2()

  return {
    meshes: [near, far],
    update(t: number) {
      near.tick(t)
      far.tick(t)
      renderer.getDrawingBufferSize(size)
      if (reflection.width !== size.x || reflection.height !== size.y) reflection.setSize(size.x, size.y)
      mirror.copy(camera)
      // Overscan keeps ripples at the frame edges from reading outside the reflection.
      mirror.zoom *= overscan
      mirror.updateProjectionMatrix()
      mirror.position.y *= -1
      camera.getWorldDirection(direction)
      direction.y *= -1
      mirror.up.set(0, 1, 0)
      mirror.lookAt(direction.add(mirror.position))
      const target = renderer.getRenderTarget()
      near.visible = false
      far.visible = false
      mirrorPass.value = 1
      renderer.setRenderTarget(reflection)
      renderer.render(scene, mirror)
      renderer.setRenderTarget(target)
      mirrorPass.value = 0
      near.visible = true
      far.visible = true
    },
  }
}
