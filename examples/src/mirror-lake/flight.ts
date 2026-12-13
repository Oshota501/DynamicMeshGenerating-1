/** A distant flock with alternating wing strokes and short glides. */
import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicMaterial, type Scene } from 'three/webgpu'

/** Animate all birds in one small triangle buffer, using absolute time for reproducible stills. */
export function createFlight(scene: Scene) {
  // Offsets from the leader, in metres.
  const formation = [
    [0, 0, 0], [1.8, 0.76, -1.4], [2.2, -0.42, 1.8], [3.9, 0.98, -2.6],
    [4.7, -0.66, 3.8], [6.2, -0.42, 4.7], [8.3, -0.91, 6.2],
  ] as const
  const geometry = new BufferGeometry()
  const position = new BufferAttribute(new Float32Array(formation.length * 7 * 3), 3)
  const indices: number[] = []
  for (let i = 0; i < formation.length; i++) {
    const base = i * 7
    for (const side of [1, 4]) {
      const elbow = base + side
      indices.push(base, elbow, elbow + 1, elbow, elbow + 1, elbow + 2)
    }
  }
  geometry.setAttribute('position', position)
  geometry.setIndex(indices)
  const flock = new Mesh(geometry, new MeshBasicMaterial({ color: 0x38203f, side: DoubleSide }))
  flock.frustumCulled = false
  scene.add(flock)

  /** Fly across the valley and turn back outside the field of view. */
  return function fly(t: number) {
    const turn = 0.043 * t - 0.24
    flock.position.set(-89 * Math.sin(turn), 15.6 + Math.sin(turn * 3), -55 + 7 * Math.sin(turn))
    flock.rotation.y = turn + 0.45
    for (const [i, [x, y, z]] of formation.entries()) {
      const phase = 8 * t + i * 1.92
      const strength = Math.max(0, Math.sin(t * 1.7 + i * 1.1))
      const beat = Math.sin(phase) * strength
      const tip = Math.sin(phase - 0.85) * strength
      const h = y + 0.07 * Math.sin(i + t * 2) - 0.044 * beat
      position.setXYZ(i * 7, x, h, z)
      for (const side of [-1, 1]) {
        const j = i * 7 + (side === -1 ? 1 : 4)
        const bank = side * Math.sin(t + i) * 0.105
        const elbow = h + 0.19 + beat * 0.21 + bank * 0.46
        position.setXYZ(j, x - 0.28, elbow, z + side * 0.38)
        position.setXYZ(j + 1, x - 0.18, elbow - 0.083, z + side * 0.42)
        position.setXYZ(j + 2, x - 0.29, h + 0.08 + tip * 0.38 + bank, z + side * 0.85)
      }
    }
    position.needsUpdate = true
  }
}
