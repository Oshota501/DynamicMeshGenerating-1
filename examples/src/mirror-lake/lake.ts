/** Wave-driven planar reflection and sun glitter for Mirror Lake. */
import { HalfFloatType, PerspectiveCamera, RenderTarget, Vector2, Vector3, type Scene, type WebGPURenderer } from 'three/webgpu'
import { Fn, cameraPosition, color, exp, float, length, mix, normalWorld, positionWorld, screenUV, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl'
import { DynamicMeshGenerator } from 'dynamic-mesh-generating'
import { fbm2, valueNoise2 } from '../grassland/tsl.js'
import { sunset } from './sky.js'

/** The lake extends from behind the camera to the nearest foothills. Local z = world z + 44. */
export function createLake(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera) {
  const lake = new DynamicMeshGenerator({
    renderer,
    surface: { orientation: 'xz', size: [208, 100], segments: [640, 480] },
    profile: {
      waves: [
        { amplitude: 0.015, wavelength: 4.25, direction: [0.2, Math.sqrt(0.96)], speed: 0.57 },
        { amplitude: 0.008, wavelength: 2.3, direction: [-0.5, Math.sqrt(0.75)], speed: 0.39, phase: 1.8 },
        { amplitude: 0.004, wavelength: 1.52, direction: [0.8, 0.6], speed: 0.32 },
        { amplitude: 0.002, wavelength: 0.87, direction: [-0.28, 0.96], speed: 0.27, phase: 0.65 },
      ],
    },
  })
  lake.position.z = -44
  scene.add(lake)

  const clock = uniform(0)
  const reflection = new RenderTarget(1, 1, { type: HalfFloatType })
  const mirror = new PerspectiveCamera()
  const direction = new Vector3()
  const size = new Vector2()

  lake.material.lights = false
  lake.material.colorNode = Fn(() => {
    const p = positionWorld.toVar()
    const v = cameraPosition.sub(p).normalize().toVar()
    // Smaller ripples break up the regular wave trains without requiring sub-centimetre triangles.
    const q = p.xz.mul(vec2(1.6, 6.3)).add(vec2(clock.mul(0.51), clock.mul(-0.78))).toVar()
    const swell = fbm2(q.mul(0.21))
    const chop = fbm2(q.add(swell.mul(3.2))).sub(0.5)
    const fine = valueNoise2(q.mul(3.8).add(clock)).sub(0.5)
    const slope = normalWorld.xz.add(vec2(chop.mul(0.025), chop.mul(0.12).add(fine.mul(0.026))))
    // The two cameras have opposite pitch. At y = 0 the projection differs only by a vertical flip.
    const uv = vec2(screenUV.x, screenUV.y.oneMinus())
    const amount = smoothstep(0.018, 0.18, v.y)
    const offset = slope.mul(vec2(0.4, -0.79)).mul(amount.mul(0.81).add(0.19))
    const reflected = texture(reflection.texture, uv.add(offset).sub(0.5).mul(0.86).add(0.5)).rgb
    const water = mix(color(0x171a37), color(0x523354), swell)
    const fresnel = float(0.92).sub(smoothstep(0.035, 0.39, v.y).mul(0.53))
    const surface = mix(water, reflected.mul(vec3(0.87, 0.81, 0.96)), fresnel)
    const half = v.add(vec3(sunset)).normalize()
    const glint = length(half.xz.sub(slope)).toVar()
    const sun = exp(glint.mul(glint).mul(-2250)).mul(3.6).add(exp(glint.mul(-16)).mul(0.46))
    return surface.add(vec3(1, 0.57, 0.18).mul(sun))
  })()

  /** Advance the simulation and draw the view from below the surface, preserving the capture target. */
  return function update(t: number) {
    clock.value = t
    lake.tick(t)
    renderer.getDrawingBufferSize(size)
    reflection.setSize(size.x, size.y)
    mirror.copy(camera)
    // Overscan keeps the ripples at the frame edges from sampling a clamped border.
    mirror.zoom *= 0.86
    mirror.updateProjectionMatrix()
    mirror.position.y *= -1
    camera.getWorldDirection(direction)
    direction.y *= -1
    mirror.lookAt(direction.add(mirror.position))
    const target = renderer.getRenderTarget()
    lake.visible = false
    renderer.setRenderTarget(reflection)
    renderer.render(scene, mirror)
    renderer.setRenderTarget(target)
    lake.visible = true
  }
}
