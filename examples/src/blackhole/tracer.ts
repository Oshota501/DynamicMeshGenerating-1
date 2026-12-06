/**
 * Full screen ray tracer for a Schwarzschild black hole. For every pixel it follows the light ray
 * backwards from the camera through curved space (the orbit equation of `physics.ts`), collects
 * the light of the accretion disk wherever the ray crosses the disk plane, and finally looks up the
 * sky in the direction the ray escapes to. Rays that fall below `r_s` stay black: that region is the
 * shadow of the event horizon.
 *
 * @packageDocumentation
 */

import * as TSL from 'three/tsl'
import { BufferAttribute, BufferGeometry, Mesh, MeshBasicNodeMaterial } from 'three/webgpu'
import { DISK_INNER_RADIUS, DISK_OUTER_RADIUS, type AccretionDisk } from './disk.js'
import { MAX_SAMPLES_PER_AXIS, MIN_SAMPLES_PER_AXIS, isSamplesPerAxis, type SamplesPerAxis } from './options.js'
import { MAX_ORBIT_ANGLE, MAX_STEPS } from './physics.js'
import { blackbodyColor, type TslNode } from './shading.js'
import { skyRadiance } from './sky.js'

/** TSL builders, untyped (see {@link TslNode}). */
const {
  Break,
  Fn,
  If,
  Loop,
  abs,
  acesFilmicToneMapping,
  atan,
  cameraPosition,
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  cos,
  cross,
  dot,
  float,
  floor,
  length,
  max,
  min,
  normalize,
  positionGeometry,
  pow,
  screenSize,
  select,
  sin,
  smoothstep,
  sqrt,
  uniform,
  vec2,
  vec3,
  vec4,
} = TSL as TslNode

/** Temperature in kelvin of the hottest ring of the disk, as emitted (before red- or blueshift). */
const PEAK_KELVIN = 4800

/** Normalises `r^(-3/4) (1 - sqrt(r_in / r))^(1/4)` to 1 at its peak `r = 49/36 r_in`. */
const TEMPERATURE_NORMALISATION = (() => {
  const r = (49 / 36) * DISK_INNER_RADIUS
  return 1 / (r ** -0.75 * (1 - Math.sqrt(DISK_INNER_RADIUS / r)) ** 0.25)
})()

/** Options for {@link BlackHoleView}. */
export interface BlackHoleViewOptions {
  /** The disk whose density texture is sampled. */
  readonly disk: AccretionDisk
  /**
   * Sub-pixel rays per axis; the pixel colour averages `n × n` rays. Must be an integer from
   * {@link MIN_SAMPLES_PER_AXIS} to {@link MAX_SAMPLES_PER_AXIS}: the shader generator unrolls one
   * ray per sample, so the value is checked before any shader code is built.
   */
  readonly samplesPerAxis: SamplesPerAxis
}

/**
 * A full screen triangle whose material ray traces the black hole. Add {@link mesh} to the scene
 * rendered with the main camera; the camera position is the observer, the hole sits at the origin.
 */
export class BlackHoleView {
  /** Mesh to add to the scene. Not frustum culled, drawn behind everything. */
  readonly mesh: Mesh
  /** Animation time in seconds. */
  readonly time = uniform(0)
  /** Exposure applied before tone mapping. */
  readonly exposure = uniform(1.0)
  /** 1 for the relativistic Doppler shift of the orbiting gas, 0 to keep only the gravitational redshift. */
  readonly doppler = uniform(1)
  /** True to show the reference grid instead of stars. */
  readonly grid = uniform(false)

  /**
   * Builds the shader.
   *
   * @param options - Disk and anti-aliasing settings.
   * @throws RangeError when `options.samplesPerAxis` is not an integer from {@link MIN_SAMPLES_PER_AXIS}
   * to {@link MAX_SAMPLES_PER_AXIS} (for example `NaN` from an unparsable URL option).
   */
  constructor(options: BlackHoleViewOptions) {
    const { disk } = options
    const samples: unknown = options.samplesPerAxis
    if (!isSamplesPerAxis(samples)) {
      throw new RangeError(
        `BlackHoleView: samplesPerAxis must be an integer from ${MIN_SAMPLES_PER_AXIS} to ${MAX_SAMPLES_PER_AXIS}, got ${String(samples)}.`,
      )
    }
    const n: number = samples
    const time = this.time
    const doppler = this.doppler
    const grid = this.grid

    /**
     * Light of the disk at a crossing point, as seen by the observer.
     *
     * @param xz - Crossing point on the disk plane.
     * @param r - Its radius.
     * @param angularMomentum - Photon angular momentum about +Y per unit energy.
     * @param observerShift - Blueshift `1 / sqrt(1 - r_s / r_obs)` of the static observer.
     * @returns vec4 of premultiplied radiance and opacity.
     */
    const diskLight = (xz: TslNode, r: TslNode, angularMomentum: TslNode, observerShift: TslNode): TslNode => {
      const omega = sqrt(float(0.5).div(r.mul(r).mul(r))).toVar()
      // Time dilation of the orbiting gas (u^t) and its Doppler factor give g = ν_obs / ν_emit.
      const ut = float(1).div(sqrt(float(1).sub(float(1.5).div(r))))
      const g = observerShift.div(ut.mul(float(1).sub(omega.mul(angularMomentum).mul(doppler))))
      const x = sqrt(float(DISK_INNER_RADIUS).div(r))
      const temperature = pow(r, -0.75).mul(pow(max(float(1).sub(x), 1e-6), 0.25)).mul(TEMPERATURE_NORMALISATION)
      const observed = temperature.mul(g).toVar()
      // A black body seen with frequency ratio g is a black body at g T: colour shifts and brightness ∝ (g T)^4.
      const radiance = blackbodyColor(observed.mul(PEAK_KELVIN)).mul(pow(observed, 4))
      const density = disk.density(xz, omega, time)
      // A thin disk is optically thick: opaque, except for the thinning gas towards the outer edge.
      const opacity = smoothstep(float(DISK_OUTER_RADIUS), float(DISK_OUTER_RADIUS - 3), r)
      return vec4(radiance.mul(density.mul(1.5).add(0.25)).mul(opacity), opacity)
    }

    /**
     * Follows one camera ray and returns the radiance it brings back.
     *
     * @param ndc - Normalised device coordinates of the ray.
     * @returns vec3 linear radiance.
     */
    const trace = Fn(([ndc]: TslNode[]) => {
      const view = cameraProjectionMatrixInverse.mul(vec4(ndc, 1, 1))
      const dirView = normalize(view.xyz.div(view.w))
      const dir = normalize(cameraWorldMatrix.mul(vec4(dirView, 0)).xyz).toVar()

      // The ray moves in the plane spanned by e1 (hole → camera) and e2 (ray direction ⟂ e1).
      const observerRadius = length(cameraPosition).toVar()
      const e1 = cameraPosition.div(observerRadius).toVar()
      const cosAlpha = dot(dir, e1).toVar()
      const perp = dir.sub(e1.mul(cosAlpha)).toVar()
      const sinAlpha = length(perp).toVar()
      const helper = select(abs(e1.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0))
      const e2 = select(sinAlpha.greaterThan(1e-6), perp.div(max(sinAlpha, 1e-12)), normalize(cross(e1, helper))).toVar()
      sinAlpha.assign(max(sinAlpha, 1e-5))

      const u = float(1).div(observerRadius).toVar()
      const v = u.negate().mul(sqrt(float(1).sub(u))).mul(cosAlpha).div(sinAlpha).toVar()
      const observerShift = float(1).div(sqrt(float(1).sub(u))).toVar()
      const impact = observerRadius.mul(sinAlpha).div(sqrt(float(1).sub(u)))
      const angularMomentum = impact.mul(e1.z.mul(e2.x).sub(e1.x.mul(e2.z))).negate().toVar()

      // y(φ) = e1.y cos φ + e2.y sin φ vanishes every π, starting at nextCrossing in [0, π).
      const crossingAngle = atan(e2.y, e1.y).add(Math.PI / 2)
      const crosses = length(vec2(e1.y, e2.y)).greaterThan(1e-5)
      const nextCrossing = select(crosses, crossingAngle.sub(floor(crossingAngle.div(Math.PI)).mul(Math.PI)), float(1e9)).toVar()

      const phi = float(0).toVar()
      const radiance = vec3(0).toVar()
      const transmittance = float(1).toVar()
      const escaped = float(0).toVar()
      const escapeAngle = float(0).toVar()

      /**
       * Right hand side of the orbit equation, as in `orbitAcceleration` of `physics.ts`.
       *
       * @param x - Inverse radius `u`.
       * @returns `d²u/dφ²`.
       */
      const accel = (x: TslNode): TslNode => x.mul(x).mul(1.5).sub(x)
      Loop(MAX_STEPS, () => {
        const h = min(float(0.12).div(u.mul(u).mul(12).add(1)), float(0.08).div(max(abs(v), 1e-3))).toVar()
        const k1u = v
        const k1v = accel(u)
        const k2u = v.add(h.mul(0.5).mul(k1v))
        const k2v = accel(u.add(h.mul(0.5).mul(k1u)))
        const k3u = v.add(h.mul(0.5).mul(k2v))
        const k3v = accel(u.add(h.mul(0.5).mul(k2u)))
        const k4u = v.add(h.mul(k3v))
        const k4v = accel(u.add(h.mul(k3u)))
        const u1 = u.add(h.div(6).mul(k1u.add(k2u.mul(2)).add(k3u.mul(2)).add(k4u))).toVar()
        const v1 = v.add(h.div(6).mul(k1v.add(k2v.mul(2)).add(k3v.mul(2)).add(k4v))).toVar()

        If(nextCrossing.lessThanEqual(phi.add(h)), () => {
          // Cubic Hermite interpolation of u at the crossing angle.
          const s = nextCrossing.sub(phi).div(h).toVar()
          const s2 = s.mul(s)
          const s3 = s2.mul(s)
          const uc = s3.mul(2).sub(s2.mul(3)).add(1).mul(u)
            .add(s3.sub(s2.mul(2)).add(s).mul(h).mul(v))
            .add(s2.mul(3).sub(s3.mul(2)).mul(u1))
            .add(s3.sub(s2).mul(h).mul(v1))
            .toVar()
          If(uc.greaterThan(1 / DISK_OUTER_RADIUS).and(uc.lessThan(1 / DISK_INNER_RADIUS)), () => {
            const r = float(1).div(uc).toVar()
            const point = e1.mul(cos(nextCrossing)).add(e2.mul(sin(nextCrossing))).mul(r)
            const light = diskLight(vec2(point.x, point.z), r, angularMomentum, observerShift).toVar()
            radiance.addAssign(light.xyz.mul(transmittance))
            transmittance.mulAssign(float(1).sub(light.w))
          })
          nextCrossing.addAssign(Math.PI)
        })
        If(u1.greaterThanEqual(1), () => {
          Break()
        })
        If(u1.lessThanEqual(0), () => {
          escapeAngle.assign(phi.add(h.mul(u).div(u.sub(u1))))
          escaped.assign(1)
          Break()
        })
        u.assign(u1)
        v.assign(v1)
        phi.addAssign(h)
        If(phi.greaterThan(MAX_ORBIT_ANGLE).or(transmittance.lessThan(0.003)), () => {
          Break()
        })
      })

      If(escaped.greaterThan(0.5).and(transmittance.greaterThan(0.003)), () => {
        const skyDir = e1.mul(cos(escapeAngle)).add(e2.mul(sin(escapeAngle)))
        radiance.addAssign(skyRadiance(skyDir, grid).mul(transmittance))
      })
      return radiance
    }).setLayout({ name: 'traceBlackHoleRay', type: 'vec3', inputs: [{ name: 'ndc', type: 'vec2' }] })

    const ndc = positionGeometry.xy.toVarying('vBlackHoleNdc')
    const pixel = vec2(2).div(screenSize)
    /** Rotation of the supersampling grid, atan(1/2), so no two sub-pixel rays share a row or column. */
    const rotation = Math.atan(0.5)
    /** Average of the n × n sub-pixel rays, tone mapped. */
    const color = Fn(() => {
      const sum = vec3(0).toVar()
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const gx = (i + 0.5) / n - 0.5
          const gy = (j + 0.5) / n - 0.5
          const ox = gx * Math.cos(rotation) - gy * Math.sin(rotation)
          const oy = gx * Math.sin(rotation) + gy * Math.cos(rotation)
          sum.addAssign(trace(ndc.add(pixel.mul(vec2(ox, oy)))))
        }
      }
      return acesFilmicToneMapping(sum.div(n * n), this.exposure)
    })()

    const material = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false })
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3))
    ;(material as TslNode).vertexNode = vec4(positionGeometry.xy, 0.5, 1)
    ;(material as TslNode).fragmentNode = vec4(color, 1)
    this.mesh = new Mesh(geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = -1
  }

  /** Frees the geometry and material. */
  dispose(): void {
    this.mesh.geometry.dispose()
    ;(this.mesh.material as MeshBasicNodeMaterial).dispose()
  }
}
