/**
 * The sky dome: a camera-centred sphere that renders the atmosphere and ray marches the clouds. It is
 * drawn in a render pass of its own and composited behind the ground.
 *
 * @packageDocumentation
 */

import { BackSide, Mesh, MeshBasicNodeMaterial, SphereGeometry, type Camera, type PerspectiveCamera, type Texture } from 'three/webgpu'
import { Fn, If, atan, cameraPosition, normalize, positionWorld, screenCoordinate, texture, vec2 } from 'three/tsl'
import type { Atmosphere } from './atmosphere.js'
import type { CloudLayer } from './clouds.js'
import { hash12 } from './tsl.js'

/**
 * A sphere that renders the atmosphere and the clouds.
 */
export class SkyDome extends Mesh<SphereGeometry, MeshBasicNodeMaterial> {
  /**
   * Creates the dome material.
   *
   * @param atmosphere - Sky model.
   * @param clouds - Cloud layer.
   * @param skyline - Optional texture from `Terrain.skyline()`: no clouds are marched below it.
   */
  constructor(atmosphere: Atmosphere, clouds: CloudLayer, skyline?: Texture) {
    const material = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false, depthTest: false })
    material.lights = false
    material.fog = false
    material.colorNode = Fn(() => {
      const dir = normalize(positionWorld.sub(cameraPosition)).toVar()
      const sky = atmosphere.skyWithSun(dir).toVar()
      // White noise offsets the march per pixel: banding turns into fine grain.
      const jitter = hash12(screenCoordinate.xy)
      if (!skyline) return clouds.march(cameraPosition, dir, sky, jitter)
      const color = sky.toVar()
      const u = atan(dir.x, dir.z.negate()).div(Math.PI * 2).add(0.5)
      If(dir.y.greaterThan(texture(skyline, vec2(u, 0.5)).x), () => {
        color.assign(clouds.march(cameraPosition, dir, sky, jitter))
      })
      return color
    })()
    super(new SphereGeometry(1, 64, 32), material)
    this.frustumCulled = false
  }

  /**
   * Centres the dome on the camera just inside its far plane. Call once per frame.
   *
   * @param camera - The rendering camera.
   */
  follow(camera: Camera): void {
    this.position.copy(camera.position)
    this.scale.setScalar((camera as PerspectiveCamera).far * 0.9)
    this.updateMatrixWorld()
  }
}
