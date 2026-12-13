/** Daylight, clouds and the sun disc shared by both views. */
import { BackSide, Mesh, MeshBasicNodeMaterial, SphereGeometry, Vector3 } from 'three/webgpu'
import { Fn, cameraPosition, color, exp, float, length, mix, positionWorld, screenCoordinate, smoothstep, vec2, vec3 } from 'three/tsl'
import { fbm2, hash12, valueNoise2 } from '../grassland/tsl.js'

/** The disc, the haze on the mountains and the specular path all use this direction. */
export const sunset = new Vector3(-0.306, 0.129, -1).normalize()

/** A layered evening sky with streaks of backlit cirrus. All colours are mixed in linear light. */
export function createSky() {
  const material = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false })
  material.colorNode = Fn(() => {
    const ray = positionWorld.sub(cameraPosition).normalize().toVar()
    const d = length(ray.sub(vec3(sunset))).toVar()
    const h = ray.y.add(d.mul(0.046))
    const warm = exp(d.mul(-3.6))
    const low = mix(color(0xff8d70), color(0xffdf92), warm)
    const mid = mix(low, color(0x985682), smoothstep(0.085, 0.31, h))
    const sky = mix(mid, color(0x142650), smoothstep(0.20, 0.44, h)).toVar()

    // Project onto a horizontal plane to foreshorten cloud detail toward the horizon.
    const p = ray.xz.div(ray.y.max(0.025)).mul(vec2(0.68, 1.2)).toVar()
    const warp = fbm2(p.mul(0.67))
    const q = p.mul(vec2(1.4, 3.6)).add(warp.mul(2.7)).toVar()
    const density = fbm2(q).mul(0.63).add(fbm2(q.mul(5.1)).mul(0.26))
      .add(valueNoise2(q.mul(45)).mul(0.11)).add(warp.sub(0.5).mul(0.46))
    const cloud = mix(color(0xff9670), color(0x502c55), smoothstep(0.15, 0.395, h))
    const rim = mix(color(0xff9070), color(0xffdf9e), warm)
    const light = mix(rim, cloud, smoothstep(0.48, 0.68, density))
    const opacity = smoothstep(0.42, 0.62, density).mul(smoothstep(0.05, 0.2, ray.y))
    sky.assign(mix(sky, light, opacity.mul(0.73)))
    sky.addAssign(vec3(1.05, 0.52, 0.115).mul(exp(d.mul(-8.3))))
    sky.addAssign(vec3(1.4, 1.1, 0.64).mul(exp(d.mul(-34))))
    sky.addAssign(vec3(3.2, 2.8, 1.5).mul(float(1).sub(smoothstep(0.031, 0.0325, d))))
    return sky.add(hash12(screenCoordinate.xy).sub(0.5).mul(0.007))
  })()
  const sky = new Mesh(new SphereGeometry(1100, 36, 20), material)
  sky.renderOrder = 10
  return sky
}
