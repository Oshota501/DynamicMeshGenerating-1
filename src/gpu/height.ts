/**
 * Compiles a {@link HeightProfile} to a TSL function that returns the height and its gradient.
 *
 * @packageDocumentation
 */

import { Fn, clamp, cos, float, floor, int, min, mix, select, sin, storage, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { StorageBufferAttribute } from 'three/webgpu'
import type { HeightProfile } from '../height-field/types.js'
import { type TslNode, uniqueName } from './tsl.js'

/**
 * Returns a key that is equal for two profiles exactly when they can share generated GPU code:
 * the same number of waves and the same height map resolution (or no map).
 *
 * @param profile - A validated profile.
 * @returns The structure key.
 */
export function heightStructureKey(profile: HeightProfile): string {
  const map = profile.heightMap
  return `${profile.waves.length}:${map ? map.resolution.join('x') : '-'}`
}

/**
 * GPU side state for one height profile: uniforms for the waves and a storage buffer for the map.
 * Numeric values can be replaced with {@link GpuHeightProfile.update} as long as the structure key is unchanged.
 */
export class GpuHeightProfile {
  /** Structure key of the compiled profile (see {@link heightStructureKey}). */
  readonly key: string
  /** Per wave `(amplitude, angular wave number, speed, phase)`. */
  private readonly waveParams: TslNode[]
  /** Per wave unit direction. */
  private readonly waveDirections: TslNode[]
  /** Map `(origin.u, origin.v, size.u, size.v)`, or `null` without a map. */
  private readonly mapRect: TslNode | null
  /** Storage attribute holding the map samples, or `null` without a map. */
  private readonly mapAttribute: StorageBufferAttribute | null
  /** Read only storage node over {@link mapAttribute}. */
  private readonly mapSamples: TslNode | null
  /** The shared time uniform in seconds. */
  private readonly time: TslNode
  /** Map columns, or `0` without a map. */
  private readonly columns: number
  /** Map rows, or `0` without a map. */
  private readonly rows: number
  /** Lazily created TSL function, see {@link heightFunction}. */
  private fn: TslNode | null = null

  /**
   * Creates the uniforms and buffers for a profile.
   *
   * @param profile - A validated profile.
   * @param time - A float uniform holding the time in seconds.
   */
  constructor(profile: HeightProfile, time: TslNode) {
    this.key = heightStructureKey(profile)
    this.time = time
    this.waveParams = profile.waves.map(() => uniform(vec4(0, 1, 0, 0)))
    this.waveDirections = profile.waves.map(() => uniform(vec2(1, 0)))
    const map = profile.heightMap
    this.columns = map ? map.resolution[0] : 0
    this.rows = map ? map.resolution[1] : 0
    if (map) {
      const count = map.resolution[0] * map.resolution[1]
      this.mapRect = uniform(vec4(0, 0, 1, 1))
      this.mapAttribute = new StorageBufferAttribute(new Float32Array(count), 1)
      this.mapSamples = storage(this.mapAttribute, 'float', count).toReadOnly()
    } else {
      this.mapRect = null
      this.mapAttribute = null
      this.mapSamples = null
    }
    this.update(profile)
  }

  /**
   * Copies the numeric values of a profile with the same structure key into the GPU uniforms and buffers.
   *
   * @param profile - A validated profile whose structure key equals {@link key}.
   * @throws Error when the structure key differs.
   */
  update(profile: HeightProfile): void {
    if (heightStructureKey(profile) !== this.key) throw new Error('height profile structure changed; rebuild instead')
    profile.waves.forEach((wave, i) => {
      this.waveParams[i].value.set(wave.amplitude, (2 * Math.PI) / wave.wavelength, wave.speed, wave.phase ?? 0)
      this.waveDirections[i].value.set(wave.direction[0], wave.direction[1])
    })
    const map = profile.heightMap
    if (map && this.mapRect && this.mapAttribute) {
      this.mapRect.value.set(map.origin[0], map.origin[1], map.size[0], map.size[1])
      ;(this.mapAttribute.array as Float32Array).set(map.samples)
      this.mapAttribute.needsUpdate = true
    }
  }

  /** Number of storage buffers this profile binds in a shader. */
  get storageBufferCount(): number {
    return this.mapAttribute ? 1 : 0
  }

  /**
   * Returns a TSL function `(u: float, v: float) => vec3(height, dh/du, dh/dv)`.
   * The function is emitted as a real WGSL function. three.js generates the code of such a function
   * once per backend and reuses it in later shaders without registering the uniforms it reads, so use
   * it in a single shader only (the mesh's own compute shader). Other shaders use {@link evaluate}.
   *
   * @returns The TSL function node.
   */
  heightFunction(): TslNode {
    if (this.fn) return this.fn
    this.fn = Fn(([u, v]: TslNode[]) => this.evaluate(u, v)).setLayout({
      name: uniqueName('dmgHeight'),
      type: 'vec3',
      inputs: [
        { name: 'u', type: 'float' },
        { name: 'v', type: 'float' },
      ],
    })
    return this.fn
  }

  /**
   * Builds the TSL expression `vec3(height, dh/du, dh/dv)` at `(u, v)` inline, without a WGSL
   * function, so every shader that uses it declares the uniforms and the map buffer it reads.
   * Call it inside a TSL `Fn` (it declares local variables).
   *
   * @param u - TSL float `u` coordinate.
   * @param v - TSL float `v` coordinate.
   * @returns TSL vec3 node.
   */
  evaluate(u: TslNode, v: TslNode): TslNode {
    const { waveParams, waveDirections, mapRect, mapSamples, time, columns, rows } = this
    let h: TslNode = float(0)
    let du: TslNode = float(0)
    let dv: TslNode = float(0)
    waveParams.forEach((params, i) => {
      const dir = waveDirections[i]
      const theta = params.y.mul(dir.x.mul(u).add(dir.y.mul(v)).sub(params.z.mul(time))).add(params.w).toVar()
      h = h.add(params.x.mul(sin(theta)))
      const slope = params.x.mul(params.y).mul(cos(theta)).toVar()
      du = du.add(slope.mul(dir.x))
      dv = dv.add(slope.mul(dir.y))
    })
    if (mapRect && mapSamples) {
      const cMax = float(columns - 1)
      const rMax = float(rows - 1)
      const fxRaw = u.sub(mapRect.x).div(mapRect.z).mul(cMax).toVar()
      const fyRaw = v.sub(mapRect.y).div(mapRect.w).mul(rMax).toVar()
      const fx = clamp(fxRaw, 0, cMax).toVar()
      const fy = clamp(fyRaw, 0, rMax).toVar()
      const x0 = int(min(floor(fx), float(columns - 2))).toVar()
      const y0 = int(min(floor(fy), float(rows - 2))).toVar()
      const tx = fx.sub(float(x0)).toVar()
      const ty = fy.sub(float(y0)).toVar()
      const i00 = y0.mul(columns).add(x0).toVar()
      const s00 = mapSamples.element(i00)
      const s10 = mapSamples.element(i00.add(1))
      const s01 = mapSamples.element(i00.add(columns))
      const s11 = mapSamples.element(i00.add(columns + 1))
      h = h.add(mix(mix(s00, s10, tx), mix(s01, s11, tx), ty))
      const insideU = fxRaw.greaterThanEqual(0).and(fxRaw.lessThanEqual(cMax))
      const insideV = fyRaw.greaterThanEqual(0).and(fyRaw.lessThanEqual(rMax))
      const gu = mix(s10.sub(s00), s11.sub(s01), ty).mul(cMax.div(mapRect.z))
      const gv = mix(s01.sub(s00), s11.sub(s10), tx).mul(rMax.div(mapRect.w))
      du = du.add(select(insideU, gu, float(0)))
      dv = dv.add(select(insideV, gv, float(0)))
    }
    return vec3(h, du, dv)
  }

  /** Frees the map storage buffer on the GPU. */
  dispose(): void {
    this.fn = null
    this.mapAttribute?.dispose()
  }
}
