/** A ridged volcanic height field and progressively hazier bands of foothills. */
import { BufferGeometry, Color, Float32BufferAttribute, Mesh, MeshBasicMaterial, type WebGPURenderer } from 'three/webgpu'
import { Fn, color, mix, normalWorld, positionWorld, smoothstep, vec3 } from 'three/tsl'
import { DynamicMeshGenerator } from 'dynamic-mesh-generating'
import { fractalNoise, hashLattice, smoothstep as smooth } from '../grassland/noise.js'
import { fbm2 } from '../grassland/tsl.js'
import { sunset } from './sky.js'

/** Stretch gullies radially down the volcano by sampling noise in polar coordinates. */
function elevation(x: number, z: number) {
  const r = Math.hypot(x, z)
  const a = Math.atan2(x, z)
  const rough = fractalNoise(x / 22, z / 22, 5, 71)
  const gully = fractalNoise(a * 22 + rough * 0.52, r / 41, 5, 113)
  const apron = Math.max(0, 1 - Math.max(0, r - 11) / 208)
  return 2 + 101 * apron ** 1.62 + 6 * rough +
    smooth(4, 39, r) * (6 * gully + 3.5 * Math.sin(17 * a + rough * 2) * apron) -
    30 * smooth(115, 143, z)
}

/** The static height map uses one compute pass, while the lake runs one per frame. */
export function createMountain(renderer: WebGPURenderer) {
  const nx = 640, nz = 384
  const samples: number[] = []
  // Centre each grid vertex in a height map cell, giving a centred gradient.
  for (let j = 0; j < nz + 2; j++) {
    for (let i = 0; i < nx + 2; i++) {
      samples.push(elevation((i - 0.5) * 0.75 - 240, (j - 0.5) * 0.75 - 144))
    }
  }
  const mountain = new DynamicMeshGenerator({
    renderer,
    surface: { orientation: 'xz', size: [480, 288], segments: [nx, nz] },
    profile: {
      waves: [],
      heightMap: {
        origin: [-240.375, -144.375], size: [480.75, 288.75],
        resolution: [nx + 2, nz + 2], samples,
      },
    },
  })
  mountain.position.set(-24, 0, -449)
  mountain.material.lights = false
  mountain.material.colorNode = Fn(() => {
    const p = positionWorld.toVar()
    const n = normalWorld.toVar()
    const grain = fbm2(p.xz.mul(0.48)).sub(0.5)
    const lit = smoothstep(-0.14, 0.59, n.dot(vec3(-0.93, 0.22, -0.29)).add(grain.mul(0.29)))
    const rock = mix(color(0x393565), color(0xf58865), lit)
    const ice = mix(color(0x9384b7), color(0xffe4bb), lit)
    const line = p.y.add(n.y.mul(40)).add(grain.mul(24)).add(fbm2(p.xz.mul(0.048)).mul(23))
    const surface = mix(rock, ice, smoothstep(103, 109, line)).mul(grain.mul(0.24).add(1))
    const haze = mix(color(0xc080a0), color(0xffb475), smoothstep(30, 150, p.x.negate()))
    const mist = p.y.add(fbm2(p.xz.mul(0.016)).mul(18))
    return mix(surface, haze, smoothstep(10, 87, mist).oneMinus().mul(0.91))
  })()
  mountain.tick(0)
  return mountain
}

/** Successive foothills fade into warm valley fog. The closest ridge hides the lake's far edge. */
export function createRidge(layer: number) {
  const distance = [268, 185, 122, 86][layer]!
  const crest = new Color([0x955477, 0x693f68, 0x46315f, 0x282245][layer])
  const fog = new Color([0xffaa87, 0xe28d93, 0xb27692, 0x896080][layer])
  const glow = new Color(0xff995a)
  const vertices: number[] = [], colors: number[] = [], indices: number[] = []
  const count = 3600
  for (let i = 0; i <= count; i++) {
    const x = 3 * (i / count - 0.5)
    const broad = fractalNoise(x * 6, 0.1, 7, layer + 1)
    const shoulder = smooth(0.12, 0.67, Math.abs(x + 0.08 * Math.sin(layer * 3.6)))
    const trees = 0.003 * hashLattice(i, layer, 2)
    const height = Math.max(0.006, 0.073 - 0.019 * layer + shoulder * 0.091 + 0.076 * broad) + trees
    const sun = Math.exp(-Math.abs(x - sunset.x / -sunset.z) * 6)
    for (let row = 0; row < 3; row++) {
      const y = row === 0 ? -0.01 : height * row / 2
      vertices.push(x * distance, y * distance, -distance)
      const c = crest.clone().lerp(fog, 0.8 * (1 - row / 2) ** 2)
      c.lerp(glow, (0.46 - 0.118 * layer) * sun).toArray(colors, colors.length)
      if (i && row) {
        const v = 3 * i + row
        indices.push(v - 4, v - 1, v, v - 4, v, v - 3)
      }
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3))
  geometry.setIndex(indices)
  return new Mesh(geometry, new MeshBasicMaterial({ vertexColors: true }))
}
