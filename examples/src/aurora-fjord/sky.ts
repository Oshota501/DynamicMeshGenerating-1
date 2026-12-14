/**
 * The arctic night sky: a deep blue gradient, two layers of stars that scintillate near the
 * horizon, a faint Milky Way with dust lanes, green airglow and the diffuse aurora that hangs low
 * in the north. Everything is computed per pixel from the view direction; no textures are used.
 *
 * @packageDocumentation
 */
import { BackSide, Mesh, MeshBasicNodeMaterial, SphereGeometry, Vector3 } from 'three/webgpu'
import {
  Fn, asin, atan, cameraPosition, cos, dot, exp, float, floor, fract, max, mix, positionWorld, pow,
  sin, smoothstep, step, uniform, vec2, vec3,
} from 'three/tsl'
import { fbm2, hash42, valueNoise2, type TslNode } from '../grassland/tsl.js'
import { MOON, clock } from './lighting.js'

/** Radius of the sky sphere. Everything else in the scene, the aurora included, lies inside it. */
export const SKY_RADIUS = 240000

/** Angle subtended by one pixel of the current view, in radians. Set by the page every frame. */
export const pixelAngle: TslNode = uniform(0.001)

/** Normal of the great circle along which the Milky Way runs: low in the west, rising to the east. */
const GALAXY = new Vector3().crossVectors(new Vector3(-0.92, 0.22, -0.32), new Vector3(0.3, 0.9, -0.31)).normalize()
/** A unit vector in the Milky Way's plane, used as the origin of its longitude. */
const GALAXY_X = new Vector3(-0.92, 0.22, -0.32).normalize()
/** The second axis of the Milky Way's plane. */
const GALAXY_Y = new Vector3().crossVectors(GALAXY, GALAXY_X).normalize()

/**
 * One layer of stars on a grid of azimuth and elevation cells, each holding at most one star.
 * The star is a small Gaussian whose width follows the pixel size, so stars stay round and
 * antialiased at any resolution, and its peak is scaled so its total light does not change.
 *
 * @param azel - Azimuth and elevation of the view direction, in radians.
 * @param cosEl - Cosine of the elevation, which shrinks azimuth distances toward the zenith.
 * @param cell - Cell size in radians.
 * @param density - Fraction of cells that hold a star.
 * @param gain - Brightness of the brightest star.
 * @param seed - Offset that decorrelates layers.
 * @param scintillation - Strength of the twinkling, larger near the horizon.
 * @returns Linear RGB radiance.
 */
function starLayer(azel: TslNode, cosEl: TslNode, cell: number, density: TslNode, gain: number, seed: number, scintillation: TslNode): TslNode {
  const grid = azel.div(cell).toVar()
  const id = floor(grid).toVar()
  const f = fract(grid).toVar()
  const sigma = max(pixelAngle.mul(0.62), 0.00028).toVar()
  const energy = float(0.00028).div(sigma).pow(2).toVar()
  let sum: TslNode = vec3(0)
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const offset = vec2(dx, dy)
      const h = hash42(id.add(offset).add(seed))
      const g = hash42(id.add(offset).add(seed + 57.31))
      const d = offset.add(h.xy.mul(0.8).add(0.1)).sub(f).mul(cell)
      const r2 = d.x.mul(cosEl).pow(2).add(d.y.mul(d.y))
      const present = step(h.w, density)
      // Most stars are faint; a power law keeps a few bright ones.
      const flux = pow(h.z, 7.5).mul(0.94).add(pow(h.z, 2).mul(0.06))
      const twinkle = sin(clock.mul(g.x.mul(9).add(4)).add(g.y.mul(60))).mul(scintillation).add(1)
      // Colour temperature from cool red-orange to hot blue-white.
      const tint = mix(vec3(1, 0.78, 0.6), vec3(0.78, 0.86, 1), smoothstep(0.05, 0.45, g.z))
      sum = sum.add(tint.mul(present.mul(flux).mul(twinkle).mul(exp(r2.div(sigma.mul(sigma).mul(-2))))))
    }
  }
  return sum.mul(gain).mul(energy)
}

/** Seconds between meteors. */
export const METEOR_PERIOD = 23
/** Time of the first meteor in seconds; another follows every {@link METEOR_PERIOD} seconds. */
export const METEOR_START = 4.2
/** How long a meteor burns, in seconds. */
const METEOR_DURATION = 0.75

/**
 * A meteor that streaks down the western sky at regular intervals: a bright head and a fading
 * trail, in azimuth and elevation.
 *
 * @param azel - Azimuth and elevation of the view direction, in radians.
 * @param cosEl - Cosine of the elevation.
 * @returns Linear RGB radiance.
 */
function meteor(azel: TslNode, cosEl: TslNode): TslNode {
  const phase = clock.sub(METEOR_START).mod(METEOR_PERIOD).div(METEOR_DURATION).toVar()
  const start = vec2(-0.42, 0.5)
  const travel = vec2(-0.2, -0.13)
  const head = start.add(travel.mul(phase.clamp(0, 1)))
  const tail = start.add(travel.mul(phase.sub(0.45).clamp(0, 1)))
  // Distance from the view direction to the segment between tail and head.
  const d = azel.sub(tail).mul(vec2(cosEl, 1)).toVar()
  const seg = head.sub(tail).mul(vec2(cosEl, 1)).toVar()
  const along = dot(d, seg).div(max(dot(seg, seg), 1e-8)).clamp(0, 1).toVar()
  const offset = d.sub(seg.mul(along))
  const width = max(pixelAngle.mul(0.7), 0.0004)
  const core = exp(dot(offset, offset).div(width.mul(width).mul(-2)))
  const life = smoothstep(0, 0.1, phase).mul(smoothstep(1.25, 0.8, phase))
  return vec3(0.85, 0.95, 1).mul(core.mul(along.pow(2)).mul(life).mul(2.2))
}

/**
 * Creates the sky sphere. It is drawn after the opaque scene with depth testing, so only the
 * pixels no surface covers are shaded.
 *
 * @returns The sky mesh.
 */
export function createSky(): Mesh {
  const material = new MeshBasicNodeMaterial({ side: BackSide, depthWrite: false })
  material.colorNode = Fn(() => {
    const ray = positionWorld.sub(cameraPosition).normalize().toVar()
    const el = asin(ray.y.clamp(-1, 1)).toVar()
    const above = max(el, 0).toVar()
    const az = atan(ray.x, ray.z.negate()).toVar()
    const cosEl = cos(el).toVar()

    // Gradient from a teal-blue horizon to a deep navy zenith.
    const sky = mix(vec3(0.012, 0.026, 0.04), vec3(0.0016, 0.0035, 0.011), smoothstep(0, 0.75, above).pow(0.6)).toVar()
    // The moonlit side of the sky is a little brighter.
    const moonward = max(dot(ray, vec3(MOON.x, MOON.y, MOON.z)), 0)
    sky.addAssign(vec3(0.004, 0.008, 0.016).mul(moonward.pow(3)))
    // Green airglow layer some ten degrees above the horizon.
    sky.addAssign(vec3(0.0035, 0.009, 0.004).mul(exp(above.sub(0.16).div(0.12).pow(2).negate())))
    // Diffuse aurora: patchy green glow low in the northern sky, drifting slowly.
    const north = smoothstep(0.1, -0.6, ray.z)
    const patches = fbm2(vec2(az.mul(3.1).add(clock.mul(0.004)), above.mul(5))).sub(0.3).max(0)
    sky.addAssign(vec3(0.006, 0.034, 0.016).mul(north.mul(patches).mul(exp(above.div(0.2).negate()))))

    // The Milky Way: a soft band with dust lanes, brightest along its centre line.
    const across = dot(ray, vec3(GALAXY.x, GALAXY.y, GALAXY.z)).toVar()
    const along = atan(dot(ray, vec3(GALAXY_Y.x, GALAXY_Y.y, GALAXY_Y.z)), dot(ray, vec3(GALAXY_X.x, GALAXY_X.y, GALAXY_X.z)))
    const band = exp(across.div(0.16).pow(2).negate()).toVar()
    const q = vec2(along.mul(7), across.mul(26)).toVar()
    const glow = fbm2(q.mul(0.5)).mul(0.6).add(fbm2(q.mul(1.9).add(4.1)).mul(0.4))
    const lanes = smoothstep(0.42, 0.66, fbm2(q.mul(vec2(1.2, 1.8)).add(vec2(7.3, 1.1)))).mul(exp(across.div(0.05).pow(2).negate()))
    const milky = band.mul(glow).mul(float(1).sub(lanes.mul(0.75))).mul(smoothstep(0.02, 0.3, above))
    sky.addAssign(vec3(0.0105, 0.0104, 0.0108).mul(milky))

    // Stars. Scintillation grows toward the horizon, where the light crosses more air.
    const azel = vec2(az, el)
    const scint = smoothstep(0.7, 0.04, above).mul(0.55).add(0.08)
    const fade = smoothstep(0.0, 0.05, above)
    const stars = starLayer(azel, cosEl, 0.0105, float(0.2), 9, 3.17, scint)
      .add(starLayer(azel, cosEl, 0.0046, band.mul(0.3).add(0.08), 0.9, 11.9, scint))
    sky.addAssign(stars.mul(fade))
    // Unresolved stars in the Milky Way.
    sky.addAssign(vec3(0.004, 0.004, 0.0045).mul(band.mul(valueNoise2(azel.mul(900)).pow(6))).mul(fade))
    sky.addAssign(meteor(azel, cosEl))
    return sky
  })()
  const sky = new Mesh(new SphereGeometry(SKY_RADIUS, 64, 32), material)
  sky.renderOrder = 10
  sky.frustumCulled = false
  return sky
}
