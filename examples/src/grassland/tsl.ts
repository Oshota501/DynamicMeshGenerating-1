/**
 * Small TSL helpers shared by the grassland example: an untyped node alias, hashes and value noise.
 *
 * @packageDocumentation
 */

import { Fn, dot, floor, fract, mix, vec2, vec3, vec4 } from 'three/tsl'

/**
 * A TSL node of any type. The shaders below are assembled from many small expressions that the
 * static TSL typings cannot follow, so nodes are handled untyped, as in the library itself.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type TslNode = any

/**
 * Hash without sine (Dave Hoskins): `vec2 → float` in `[0, 1)`. Stable for integer inputs up to a few thousand.
 */
export const hash12: TslNode = Fn(([p]: TslNode[]) => {
  const p3: TslNode = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar()
  p3.addAssign(dot(p3, p3.yzx.add(33.33)))
  return fract(p3.x.add(p3.y).mul(p3.z))
}).setLayout({ name: 'grassHash12', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] })

/**
 * Hash without sine: `vec2 → vec4`, four independent values in `[0, 1)`.
 */
export const hash42: TslNode = Fn(([p]: TslNode[]) => {
  const p4: TslNode = fract(vec4(p.x, p.y, p.x, p.y).mul(vec4(0.1031, 0.103, 0.0973, 0.1099))).toVar()
  p4.addAssign(dot(p4, p4.wzxy.add(33.33)))
  return fract(p4.xxyz.add(p4.yzzw).mul(p4.zywx))
}).setLayout({ name: 'grassHash42', type: 'vec4', inputs: [{ name: 'p', type: 'vec2' }] })

/**
 * Hash without sine: `vec3 → vec3` in `[0, 1)`.
 */
export const hash33: TslNode = Fn(([p]: TslNode[]) => {
  const p3: TslNode = fract(p.mul(vec3(0.1031, 0.103, 0.0973))).toVar()
  p3.addAssign(dot(p3, p3.yxz.add(33.33)))
  return fract(p3.xxy.add(p3.yxx).mul(p3.zyx))
}).setLayout({ name: 'grassHash33', type: 'vec3', inputs: [{ name: 'p', type: 'vec3' }] })

/**
 * Smooth 2D value noise in `[0, 1]` with a cubic fade.
 */
export const valueNoise2: TslNode = Fn(([p]: TslNode[]) => {
  const i: TslNode = floor(p).toVar()
  const f: TslNode = fract(p).toVar()
  const u: TslNode = f.mul(f).mul(f.mul(-2).add(3)).toVar()
  const a = hash12(i)
  const b = hash12(i.add(vec2(1, 0)))
  const c = hash12(i.add(vec2(0, 1)))
  const d = hash12(i.add(vec2(1, 1)))
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y)
}).setLayout({ name: 'grassValueNoise2', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] })

/**
 * Three octaves of {@link valueNoise2}, in `[0, 1]`.
 */
export const fbm2: TslNode = Fn(([p]: TslNode[]) => {
  const a = valueNoise2(p).mul(0.5)
  const b = valueNoise2(p.mul(2.03).add(vec2(17.1, 3.7))).mul(0.3)
  const c = valueNoise2(p.mul(4.11).add(vec2(-5.3, 11.9))).mul(0.2)
  return a.add(b).add(c)
}).setLayout({ name: 'grassFbm2', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] })
