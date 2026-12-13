/** Small clusters of weathered boulders and wind-bent pines along the lakeshore. */
import { BufferAttribute, Color, Group, IcosahedronGeometry, Mesh, MeshBasicMaterial, Vector3 } from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { hashLattice } from '../grassland/noise.js'
import { createPine } from './pine.js'

/** Build an irregular outcrop around the origin with its waterline at zero. */
function outcrop(seed: number) {
  const rocks = []
  const p = new Vector3()
  const tint = new Color()
  const highlight = new Color(0x664058)
  for (let i = 0; i < 72; i++) {
    const a = hashLattice(i, 1, seed) * Math.PI * 2
    const r = i === 0 ? 0 : 0.45 + hashLattice(i, 2, seed) * 0.8
    const scale = (1.47 - r) * (0.18 + 0.31 * hashLattice(i, 3, seed))
    const rock = new IcosahedronGeometry(i === 0 ? 0.86 : scale, 1)
    rock.scale(1.1, 0.49 + hashLattice(i, 4, seed) * 0.32, 0.82)
    rock.rotateY(a).translate(Math.cos(a) * r, -0.04, Math.sin(a) * r * 0.6)
    const position = rock.getAttribute('position')
    const colors = new Float32Array(position.count * 3)
    const normal = rock.getAttribute('normal')
    for (let j = 0; j < position.count; j++) {
      p.fromBufferAttribute(position, j)
      p.y *= 0.88 + 0.16 * Math.sin(p.x * 14 + p.z * 19)
      position.setXYZ(j, p.x, p.y, p.z)
      const light = Math.max(0, normal.getY(j) * 0.5 - normal.getX(j) * 0.5)
      tint.setHex(0x0e0c22).lerp(highlight, light ** 3 * 0.82)
      tint.multiplyScalar(0.75 + Math.max(0, p.y) * 1.8)
      tint.toArray(colors, 3 * j)
    }
    rock.setAttribute('color', new BufferAttribute(colors, 3))
    rocks.push(rock)
  }
  return new Mesh(mergeGeometries(rocks), new MeshBasicMaterial({ vertexColors: true }))
}

/** Arrange the silhouettes on opposite shores with a gap for the reflection of the sun. */
export function createIslands() {
  const islands = new Group()
  for (const [seed, x, z, size] of [
    [42, -16.25, -29, 5.15],
    [54, 8.5, -13.5, 2.7],
    [71, -8.7, -55, 2.45],
  ] as const) {
    const island = outcrop(seed)
    island.position.set(x, 0, z)
    island.scale.setScalar(size)
    const side = x > 0 ? -1 : 1
    for (const [i, offset, h] of [[0, -0.09, 1.17], [1, 0.39, 0.56], [2, -0.69, 0.57]] as const) {
      const pine = createPine(seed + i)
      pine.position.set(offset * side, 0.28 - Math.abs(offset) * 0.23, 0)
      pine.scale.set(side * h, h, h)
      island.add(pine)
    }
    islands.add(island)
  }
  return islands
}
