/**
 * Mirror Lake. A volcanic height map and a moving wave mesh seen in the last light of day.
 *
 * @packageDocumentation
 */
import { DirectionalLight, HemisphereLight, Vector3 } from 'three/webgpu'
import { installCapture } from '../capture.js'
import { createExample, frozenTime, showMessage } from '../common.js'
import { createFlight } from './flight.js'
import { createIslands } from './islands.js'
import { createLake } from './lake.js'
import { createMountain, createRidge } from './mountain.js'
import { createTorii } from './torii.js'
import { createSky } from './sky.js'

/** Initialise WebGPU, frame the lake and start the animation. */
async function main() {
  const { renderer, scene, camera, controls } = await createExample(
    new Vector3(0, 2.15, 0), new Vector3(0, 2.78, -18),
  )
  scene.clear()
  const key = new DirectionalLight(0xffbc76, 3.1)
  key.position.set(-8, 4, 2)
  scene.add(key, new HemisphereLight(0xffdeec, 0x926585, 1.35))
  scene.add(createSky(), createMountain(renderer))
  for (let i = 0; i < 4; i++) scene.add(createRidge(i))
  const gate = createTorii()
  gate.position.set(5.35, 0, -20.5)
  gate.rotation.y = 0.095
  scene.add(gate, createIslands())
  const fly = createFlight(scene)
  const updateLake = createLake(renderer, scene, camera)

  /** Reflect the birds at exactly the time used to render the main view. */
  function update(t: number) {
    fly(t)
    updateLake(t)
  }

  controls.enablePan = false
  controls.minAzimuthAngle = -0.21
  controls.maxAzimuthAngle = 0.21
  controls.minPolarAngle = Math.PI / 2 - 0.085
  controls.maxPolarAngle = Math.PI / 2 + 0.105
  controls.minDistance = 12
  controls.maxDistance = 23
  controls.rotateSpeed = 0.28
  controls.saveState()
  let dirty = true
  controls.addEventListener('change', () => { dirty = true })
  camera.far = 1400

  /** Widen the vertical field of view on narrow screens to keep the gate and peak together. */
  function frame() {
    camera.fov = 2 * Math.atan(Math.max(0.345, 0.465 / camera.aspect)) * 180 / Math.PI
    camera.updateProjectionMatrix()
    dirty = true
  }
  frame()
  window.addEventListener('resize', frame)
  renderer.domElement.addEventListener('dblclick', () => controls.reset())

  const requested = frozenTime()
  const fixed = Number.isFinite(requested) ? requested : null
  const toggle = document.querySelector<HTMLButtonElement>('#toggle')!
  let paused = fixed !== null
  let t = fixed ?? 0
  let previous = performance.now()
  /** Resume at the displayed time, including after opening a frozen frame. */
  function togglePause() {
    paused = !paused
    toggle.textContent = paused ? 'Play' : 'Pause'
    previous = performance.now()
  }
  toggle.textContent = paused ? 'Play' : 'Pause'
  toggle.addEventListener('click', togglePause)
  window.addEventListener('keydown', event => {
    if (event.code === 'Space' && event.target === document.body) {
      event.preventDefault()
      if (!event.repeat) togglePause()
    }
  })
  document.querySelector('#save')!.addEventListener('click', () => {
    // Copy the canvas immediately after drawing, before the browser discards its contents.
    update(t)
    renderer.render(scene, camera)
    renderer.domElement.toBlob(blob => {
      if (!blob) return showMessage('Could not save the current frame.')
      const link = document.createElement('a')
      link.download = 'mirror-lake.png'
      link.href = URL.createObjectURL(blob)
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
    })
  })
  installCapture(renderer, scene, camera, update)
  renderer.setAnimationLoop(ms => {
    if (paused && !dirty) return
    dirty = false
    if (!paused) t += Math.min(0.1, Math.max(0, (ms - previous) / 1000))
    previous = ms
    update(t)
    renderer.render(scene, camera)
  })
}

main().catch((error: unknown) => {
  console.error(error)
  showMessage(String(error))
})
