/**
 * The raindrops: one `DynamicInstances` holding every drop, drawn by two `DynamicInstanceBatch`
 * meshes, one draw call each per render pass.
 *
 * - **On the GPU, every frame:** weak gravity pulls each drop towards its own terminal speed and a
 *   gusty breeze pushes it sideways. Velocity is per-drop state that carries over to the next frame.
 *   A drop that leaves the bottom of the volume starts again at the top, at a new random `x` drawn
 *   from its ID and a per-drop restart count.
 * - **Selection on the GPU:** drops nearer than the switch distance are drawn as spheres, the others
 *   as thin streaks along their velocity; streaks outside the view are skipped.
 * - **Scripted drops:** the first instances belong to the scripted pairs. The update leaves them
 *   alone; the CPU writes their pose with `setInstance()` and hides them while their merge is drawn
 *   by the local SDF mesh.
 *
 * @packageDocumentation
 */

import {
  AdditiveBlending,
  IcosahedronGeometry,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  PlaneGeometry,
  type WebGPURenderer,
} from 'three/webgpu'
import {
  If,
  abs,
  cameraPosition,
  cross,
  dot,
  float,
  hash,
  length,
  max,
  min,
  mix,
  normalView,
  normalWorld,
  normalize,
  positionViewDirection,
  pow,
  sin,
  smoothstep,
  uint,
  uniform,
  uv,
  varyingProperty,
  vec3,
} from 'three/tsl'
import { DynamicInstances, type DynamicInstanceBatch, type InstanceVertexContext } from 'dynamic-mesh-generating'
import { GRAVITY, HERO_PAIRS, type PairState } from './script.js'
import { CAMERA_Z, HEIGHT_BASE, HEIGHT_SLOPE, WIDTH_BASE, WIDTH_SLOPE, placeDrops } from './volume.js'

/** Constant per-drop values. */
export type DropAttributes = {
  /** Terminal fall speed. */
  readonly terminal: { readonly type: 'float'; readonly values: Float32Array }
  /** 1 for the scripted drops, which the CPU moves; 0 for the rain. */
  readonly scripted: { readonly type: 'float'; readonly values: Float32Array }
}

/** Per-drop state carried from frame to frame on the GPU. */
export type DropState = {
  /** Velocity in scene units per second. */
  readonly velocity: { readonly type: 'vec3'; readonly values: Float32Array }
  /** How many times the drop has restarted at the top; seeds its new position. */
  readonly restarts: { readonly type: 'float' }
  /** 1 while the drop must not be drawn (a scripted drop that is merging or already merged). */
  readonly hidden: { readonly type: 'float' }
}

/** Seconds of motion a streak shows, like a camera exposure. */
const STREAK_EXPOSURE = 0.3

/** The rain: instances, batches and the number of scripted drops. */
export interface Rain {
  /** Every drop. The scripted drops come first. */
  readonly drops: DynamicInstances<DropAttributes, DropState>
  /** Near drops, drawn as spheres. */
  readonly spheres: DynamicInstanceBatch<DropAttributes, DropState>
  /** Far drops, drawn as camera-facing streaks. */
  readonly streaks: DynamicInstanceBatch<DropAttributes, DropState>
  /** Number of background drops. */
  readonly background: number
  /** Wind strength uniform (1 is a breeze). */
  readonly wind: { value: number }
  /**
   * Writes the scripted drops of one pair to the GPU.
   *
   * @param pair - Index into `HERO_PAIRS`.
   * @param state - The pair's state at the current time.
   */
  setPair(pair: number, state: PairState): void
}

/**
 * Gives a node material the look of a water drop: a dark, glossy body that reflects the scene's
 * environment, a bright lower half where the drop refracts the sky like a lens, and a light rim.
 * Used by the instanced spheres and by the local SDF mesh so a drop looks the same in both.
 *
 * @param material - A standard node material.
 */
export function applyWaterLook(material: MeshStandardNodeMaterial): void {
  material.color.setHex(0x101820)
  material.roughness = 0.04
  material.metalness = 0
  const facing = abs(dot(normalView, positionViewDirection)).clamp(0, 1)
  const rim = pow(float(1).sub(facing), 3)
  const lens = smoothstep(-0.95, 0.2, normalWorld.y).oneMinus()
  material.emissiveNode = mix(vec3(0.03, 0.04, 0.05), vec3(0.42, 0.48, 0.55), lens).add(vec3(0.42, 0.5, 0.58).mul(rim).mul(0.5))
}

/**
 * Creates the drops and their batches.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @param background - Number of background drops.
 * @param nearDistance - Distance where drops switch from spheres to streaks.
 * @param wind - Initial wind strength.
 * @returns The rain.
 */
export function createRain(renderer: WebGPURenderer, background: number, nearDistance: number, wind: number): Rain {
  const scripted = HERO_PAIRS.length * 2
  const placement = placeDrops(background)
  const count = scripted + background
  const positions = new Float32Array(count * 3)
  const scales = new Float32Array(count).fill(0.1)
  const terminal = new Float32Array(count).fill(1)
  const flags = new Float32Array(count)
  const velocity = new Float32Array(count * 3)
  flags.fill(1, 0, scripted)
  positions.set(placement.positions, scripted * 3)
  scales.set(placement.radii, scripted)
  terminal.set(placement.speeds, scripted)
  for (let i = 0; i < background; i++) velocity[(scripted + i) * 3 + 1] = -(placement.speeds[i] as number)

  const windStrength = uniform(wind)
  const drops = new DynamicInstances<DropAttributes, DropState>({
    renderer,
    count,
    positions,
    scales,
    attributes: {
      terminal: { type: 'float', values: terminal },
      scripted: { type: 'float', values: flags },
    },
    state: { velocity: { type: 'vec3', values: velocity }, restarts: { type: 'float' }, hidden: { type: 'float' } },
    update: ({ id, position, state, attributes, time, delta }) => {
      If(attributes.scripted.lessThan(0.5), () => {
        const dt = min(max(delta, 0), 0.1)
        const v = state.velocity
        // Weak gravity accelerates the drop until air drag balances it at the terminal speed.
        v.y.assign(v.y.sub(float(GRAVITY).mul(float(1).add(v.y.div(attributes.terminal))).mul(dt)))
        // A gusty breeze, varying slowly in time and with depth.
        const gust = sin(time.mul(0.45).add(position.z.mul(0.21))).mul(0.5).add(0.5)
        v.x.assign(mix(v.x, windStrength.mul(gust.mul(0.08).add(0.05)), min(dt.mul(1.5), 1)))
        position.addAssign(v.mul(dt))

        // Leaving the bottom: start again at the top, at a new x drawn from the ID and restart count.
        const depth = float(CAMERA_Z).sub(position.z)
        const halfHeight = depth.mul(HEIGHT_SLOPE).add(HEIGHT_BASE)
        const halfWidth = depth.mul(WIDTH_SLOPE).add(WIDTH_BASE)
        If(position.y.lessThan(halfHeight.negate()), () => {
          state.restarts.addAssign(1)
          position.y.addAssign(halfHeight.mul(2))
          const seed = id.add(uint(state.restarts).mul(uint(104729)))
          position.x.assign(hash(seed).mul(2).sub(1).mul(halfWidth))
          v.y.assign(attributes.terminal.negate())
        })
        // The wind may carry a drop out at the side: it comes back in on the other side.
        If(position.x.greaterThan(halfWidth), () => {
          position.x.subAssign(halfWidth.mul(2))
        })
        If(position.x.lessThan(halfWidth.negate()), () => {
          position.x.addAssign(halfWidth.mul(2))
        })
      })
    },
  })

  // Near drops: smooth spheres with the water look.
  const sphereMaterial = new MeshStandardNodeMaterial()
  applyWaterLook(sphereMaterial)
  const spheres = drops.createBatch({
    geometry: new IcosahedronGeometry(1, 3),
    material: sphereMaterial,
    select: ({ state, distance, inView, scale }) => state.hidden.lessThan(0.5).and(distance.lessThan(nearDistance)).and(inView(scale.x.mul(1.5))),
  })
  spheres.name = 'drops (spheres)'

  // Far drops: a thin quad along the velocity, turned to face the camera, faded with distance.
  const fade = varyingProperty('float', 'vRainFade')
  const streakMaterial = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending })
  streakMaterial.fog = false
  const across = float(1).sub(abs(uv().x.mul(2).sub(1)))
  const along = smoothstep(0, 0.75, uv().y).mul(smoothstep(0.85, 1, uv().y).oneMinus())
  streakMaterial.colorNode = vec3(0.62, 0.7, 0.8)
  streakMaterial.opacityNode = across.mul(along).mul(fade).mul(0.6)
  /**
   * Stretches the unit quad into a streak. The batch stays at the origin, so object space is world space.
   *
   * @param context - Vertex context of the batch.
   * @returns The new position.
   */
  const streak = ({ position, state, scale, geometryPosition: g }: InstanceVertexContext<DropAttributes, DropState>) => {
    const v = state.velocity
    const speed = length(v)
    const axis = normalize(v.add(vec3(0, -1e-4, 0)))
    const toCamera = cameraPosition.sub(position)
    const depth = length(toCamera)
    const side = normalize(cross(axis, toCamera))
    // At least about one pixel wide at 1080p, so far streaks do not flicker.
    const width = max(scale.x.mul(0.7), depth.mul(0.0011))
    const size = scale.x.mul(2).add(speed.mul(STREAK_EXPOSURE))
    fade.assign(float(1).sub(smoothstep(24, 42, depth)))
    // The quad's +y end leads: the bright head is in front and the tail fades out behind it.
    return { position: position.add(side.mul(g.x.mul(width))).add(axis.mul(g.y.mul(size))) }
  }
  const streaks = drops.createBatch({
    geometry: new PlaneGeometry(1, 1),
    material: streakMaterial,
    select: ({ state, distance, inView, scale }) =>
      state.hidden.lessThan(0.5).and(distance.greaterThanEqual(nearDistance)).and(inView(scale.x.mul(2).add(0.6))),
    vertex: streak,
  })
  streaks.name = 'drops (streaks)'

  const setPair = (pair: number, state: PairState): void => {
    const fastHidden = state.phase === 'merging' ? 1 : 0
    const slowHidden = state.phase === 'falling' ? 0 : 1
    drops.setInstance(pair * 2, {
      position: state.fast.centre,
      scale: state.fast.radius,
      state: { velocity: state.fast.velocity, hidden: fastHidden },
    })
    drops.setInstance(pair * 2 + 1, {
      position: state.slow.centre,
      scale: state.slow.radius,
      state: { velocity: state.slow.velocity, hidden: slowHidden },
    })
  }

  return { drops, spheres, streaks, background, wind: windStrength, setPair }
}
