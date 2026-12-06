/**
 * Example: a Schwarzschild black hole with a thin accretion disk.
 *
 * The disk gas is a `DynamicMeshGenerator` height field: the GPU regenerates its relief every frame
 * and the relief is drawn from above into a density texture. A full screen shader then follows each
 * pixel's light ray backwards through curved space, so the disk, the shadow of the event horizon
 * and the stars behind the hole all appear where bent light puts them.
 *
 * URL options: `?t=2` freezes the time, `?sky=grid` shows a reference grid instead of stars,
 * `?doppler=0` turns off the Doppler shift of the gas, `?elevation=8&distance=28` place the camera
 * (degrees above the disk, distance in Schwarzschild radii), `?ss=2` traces 2 × 2 rays per pixel
 * (default 2 on standard screens, 1 on high density screens).
 */
import { Color, Vector3 } from 'three/webgpu'
import { AccretionDisk, BlackHoleView } from './blackhole/index.js'
import { installCapture } from './capture.js'
import { createExample, frozenTime, showMessage } from './common.js'

/** Builds the scene and starts the frame loop. */
async function main(): Promise<void> {
  const params = new URLSearchParams(location.search)
  // By default the camera is 8° above the disk plane, 28 r_s from the hole.
  const elevation = (Number(params.get('elevation') ?? 8) * Math.PI) / 180
  const distance = Math.min(Math.max(Number(params.get('distance') ?? 28), 6), 80)
  const start = new Vector3(0, Math.sin(elevation), Math.cos(elevation)).multiplyScalar(distance)
  const { renderer, scene, camera, controls } = await createExample(start)
  scene.clear()
  scene.background = new Color(0x000000)
  camera.fov = 36
  camera.updateProjectionMatrix()
  controls.enablePan = false
  controls.enableDamping = true
  // Stay well outside the photon sphere (1.5 r_s); the shader assumes a static observer outside it.
  controls.minDistance = 6
  controls.maxDistance = 80

  const disk = new AccretionDisk(renderer)
  // High density screens already sample each CSS pixel several times; elsewhere trace 2 × 2 rays per pixel.
  const view = new BlackHoleView({ disk, samplesPerAxis: Number(params.get('ss') ?? (window.devicePixelRatio >= 2 ? 1 : 2)) })
  view.grid.value = params.get('sky') === 'grid'
  view.doppler.value = params.get('doppler') === '0' ? 0 : 1
  scene.add(view.mesh)

  const fixed = frozenTime()
  /**
   * Sets the shader time and regenerates the disk for it.
   *
   * @param t - Time in seconds.
   */
  const update = (t: number): void => {
    view.time.value = t
    disk.update(t)
  }
  installCapture(renderer, scene, camera, update)
  // Screenshots render on demand; an animation loop would compete with them for the (software) GPU.
  if (params.has('capture')) return
  renderer.setAnimationLoop((timeMs) => {
    controls.update()
    update(fixed ?? timeMs / 1000)
    renderer.render(scene, camera)
  })
}

main().catch((error: unknown) => {
  console.error(error)
  showMessage(String(error))
})
