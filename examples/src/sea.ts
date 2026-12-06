/**
 * Example: a textureless sea. Several waves are summed on a horizontal grid; vertices and normals are
 * updated on the GPU every frame and lighting reveals the wave relief.
 */
import { Fog, Vector3 } from 'three/webgpu'
import { DynamicMeshGenerator, type HeightProfile } from 'dynamic-mesh-generating'
import { installCapture } from './capture.js'
import { createExample, frozenTime, showMessage } from './common.js'

/** Waves of different directions, lengths and speeds. */
const profile: HeightProfile = {
  waves: [
    { amplitude: 0.26, wavelength: 5.5, direction: [1, 0], speed: 1.2 },
    { amplitude: 0.12, wavelength: 2.9, direction: [0.6, 0.8], speed: 0.9, phase: 1.3 },
    { amplitude: 0.06, wavelength: 1.6, direction: [-0.8, 0.6], speed: 0.7, phase: 0.4 },
    { amplitude: 0.025, wavelength: 0.9, direction: [0.28, -0.96], speed: 0.5 },
  ],
}

/** Builds the scene and starts the frame loop. */
async function main(): Promise<void> {
  const { renderer, scene, camera } = await createExample(new Vector3(9, 4.6, 11), new Vector3(0, -0.6, 0))
  const sea = new DynamicMeshGenerator({
    renderer,
    surface: { orientation: 'xz', size: [40, 40], segments: [320, 320] },
    profile,
    color: 0x176b87,
  })
  sea.material.roughness = 0.42
  sea.material.metalness = 0.1
  scene.add(sea)
  scene.fog = new Fog(0xbfd9ea, 14, 34)

  const fixed = frozenTime()
  installCapture(renderer, scene, camera, (t) => sea.tick(t))
  renderer.setAnimationLoop((timeMs) => {
    sea.tick(fixed ?? timeMs / 1000)
    renderer.render(scene, camera)
  })
}

main().catch((error: unknown) => {
  console.error(error)
  showMessage(String(error))
})
