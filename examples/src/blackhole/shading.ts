/**
 * Small TSL helpers shared by the black hole shaders: black body colour, hashing and rotation.
 *
 * @packageDocumentation
 */

import * as TSL from 'three/tsl'

/**
 * A TSL node of any type. The shaders mix scalar, vector and integer nodes in ways the static TSL
 * typings do not follow, so nodes are handled untyped, as in the library's own shader generators.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type TslNode = any

/** TSL builders, untyped (see {@link TslNode}). */
const { Fn, clamp, cos, float, max, sin, uint, vec2, vec3 } = TSL as TslNode

/**
 * Linear sRGB colour of a black body, scaled to luminance 1. Uses Krystek's rational fit of the
 * Planckian locus in CIE 1960 (u, v), converted to XYZ and then to linear sRGB (D65).
 * Temperatures are clamped to the fit's range of 1000 K to 15000 K.
 *
 * @param kelvin - TSL float temperature in kelvin.
 * @returns TSL vec3 linear sRGB colour with luminance 1.
 */
export const blackbodyColor: (kelvin: TslNode) => TslNode = Fn(([kelvin]: TslNode[]) => {
  const t = clamp(kelvin, 1000, 15000).toVar()
  const t2 = t.mul(t).toVar()
  const u = float(0.860117757).add(t.mul(1.54118254e-4)).add(t2.mul(1.28641212e-7))
    .div(float(1).add(t.mul(8.42420235e-4)).add(t2.mul(7.08145163e-7))).toVar()
  const v = float(0.317398726).add(t.mul(4.22806245e-5)).add(t2.mul(4.20481691e-8))
    .div(float(1).sub(t.mul(2.89741816e-5)).add(t2.mul(1.61456053e-7))).toVar()
  const d = u.mul(2).sub(v.mul(8)).add(4).toVar()
  const x = u.mul(3).div(d).toVar()
  const y = v.mul(2).div(d).toVar()
  const X = x.div(y)
  const Z = float(1).sub(x).sub(y).div(y)
  const r = X.mul(3.2404542).sub(1.5371385).sub(Z.mul(0.4985314))
  const g = X.mul(-0.969266).add(1.8760108).add(Z.mul(0.041556))
  const b = X.mul(0.0556434).sub(0.2040259).add(Z.mul(1.0572252))
  return max(vec3(r, g, b), vec3(0))
})

/**
 * PCG3D integer hash of a cell with non-negative integer coordinates (Jarzynski & Olano 2020).
 *
 * @param cell - TSL vec3 of whole, non-negative numbers.
 * @returns TSL vec3 of three independent values in `[0, 1]`.
 */
export const hash3: (cell: TslNode) => TslNode = Fn(([cell]: TslNode[]) => {
  const x = uint(cell.x).mul(uint(1664525)).add(uint(1013904223)).toVar()
  const y = uint(cell.y).mul(uint(1664525)).add(uint(1013904223)).toVar()
  const z = uint(cell.z).mul(uint(1664525)).add(uint(1013904223)).toVar()
  x.addAssign(y.mul(z))
  y.addAssign(z.mul(x))
  z.addAssign(x.mul(y))
  x.assign(x.bitXor(x.shiftRight(uint(16))))
  y.assign(y.bitXor(y.shiftRight(uint(16))))
  z.assign(z.bitXor(z.shiftRight(uint(16))))
  x.addAssign(y.mul(z))
  y.addAssign(z.mul(x))
  z.addAssign(x.mul(y))
  return vec3(float(x), float(y), float(z)).div(4294967295.0)
})

/**
 * Rotates a point of the disk plane about the +Y axis. A positive angle turns +X towards -Z,
 * the direction the disk gas orbits in.
 *
 * @param xz - TSL vec2 `(x, z)`.
 * @param angle - TSL float angle in radians.
 * @returns TSL vec2 rotated `(x, z)`.
 */
export function rotateY(xz: TslNode, angle: TslNode): TslNode {
  const c = cos(angle)
  const s = sin(angle)
  return vec2(xz.x.mul(c).add(xz.y.mul(s)), xz.y.mul(c).sub(xz.x.mul(s)))
}
