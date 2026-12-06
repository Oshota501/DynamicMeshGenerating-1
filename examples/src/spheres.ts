/**
 * Example: two spheres joined with `smoothUnion`. Their distance oscillates, so the surface
 * merges into one blob and splits into two again; the GPU decides how many triangles to draw.
 */
import { Vector3 } from 'three/webgpu'
import { DynamicMeshGenerator, type SdfNode } from 'dynamic-mesh-generating'
import { installCapture } from './capture.js'
import { createExample, frozenTime, showMessage } from './common.js'

/**
 * Two spheres on the X axis blended with a smooth union.
 *
 * @param halfSeparation - Distance from the origin to each sphere centre.
 * @returns The SDF tree.
 */
function mergedSpheres(halfSeparation: number): SdfNode {
  return {
    kind: 'smoothUnion',
    radius: 0.24,
    a: { kind: 'transform', translation: [-halfSeparation, 0, 0], child: { kind: 'sphere', radius: 0.65 } },
    b: { kind: 'transform', translation: [halfSeparation, 0, 0], child: { kind: 'sphere', radius: 0.65 } },
  }
}

/**
 * Half separation at a given time: overlapping at the minimum, clearly apart at the maximum.
 *
 * @param t - Time in seconds.
 * @returns Half separation in scene units.
 */
function separationAt(t: number): number {
  return 0.85 + 0.35 * Math.sin(t)
}

/** Builds the scene and starts the frame loop. */
async function main(): Promise<void> {
  const { renderer, scene, camera } = await createExample(new Vector3(0.6, 1.4, 4.4))
  const fixed = frozenTime()
  const mesh = DynamicMeshGenerator.fromSdf({
    renderer,
    field: mergedSpheres(separationAt(fixed ?? 0)),
    bounds: { min: [-2, -1.25, -1.25], max: [2, 1.25, 1.25] },
    cells: [64, 40, 40],
    color: 0x91dc78,
  })
  scene.add(mesh)
  installCapture(renderer, scene, camera, (t) => {
    mesh.setField(mergedSpheres(separationAt(t)))
    mesh.tick(t)
  })

  renderer.setAnimationLoop((timeMs) => {
    const t = fixed ?? timeMs / 1000
    mesh.setField(mergedSpheres(separationAt(t)))
    mesh.tick(t)
    renderer.render(scene, camera)
  })
}

main().catch((error: unknown) => {
  console.error(error)
  showMessage(String(error))
})
