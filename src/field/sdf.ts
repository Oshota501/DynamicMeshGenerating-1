/**
 * Validation and CPU evaluation of signed distance field trees.
 *
 * @packageDocumentation
 */

import { evaluateHeight, requireFinite, requirePositive, requireTuple, requireUnit, validateHeightProfile } from '../height-field/profile.js'
import type { Bounds3, Quaternion, SdfNode, Vec3 } from './types.js'

/**
 * Validates an SDF tree and returns a deeply frozen snapshot with every optional value filled in.
 *
 * @param node - Root of the tree.
 * @param name - Human readable path used in error messages.
 * @returns A validated snapshot that later edits to the input cannot affect.
 * @throws RangeError when a value is invalid, a node kind is unknown or the tree contains a cycle.
 */
export function validateSdfNode(node: SdfNode, name = 'field'): SdfNode {
  return validateNode(node, name, new Set())
}

/**
 * Recursive worker for {@link validateSdfNode}.
 *
 * @param node - Node to validate.
 * @param name - Human readable path used in error messages.
 * @param ancestors - Nodes on the current path, used to detect cycles.
 * @returns A validated, frozen copy of the node.
 */
function validateNode(node: SdfNode, name: string, ancestors: Set<object>): SdfNode {
  if (typeof node !== 'object' || node === null) throw new RangeError(`${name} must be an object`)
  if (ancestors.has(node)) throw new RangeError(`${name} creates a cycle in the SDF tree`)
  ancestors.add(node)
  try {
    switch (node.kind) {
      case 'sphere':
        return Object.freeze({ kind: 'sphere', radius: requirePositive(node.radius, `${name}.radius`) })
      case 'box': {
        const h = requireTuple(node.halfExtents, 3, `${name}.halfExtents`)
        h.forEach((v, i) => requirePositive(v, `${name}.halfExtents[${i}]`))
        return Object.freeze({ kind: 'box', halfExtents: Object.freeze(h as unknown as Vec3) })
      }
      case 'plane': {
        const n = requireTuple(node.normal, 3, `${name}.normal`)
        requireUnit(n, `${name}.normal`)
        return Object.freeze({
          kind: 'plane',
          normal: Object.freeze(n as unknown as Vec3),
          offset: requireFinite(node.offset, `${name}.offset`),
        })
      }
      case 'heightSurface':
        if (node.orientation !== 'xz' && node.orientation !== 'xy') {
          throw new RangeError(`${name}.orientation must be 'xz' or 'xy'`)
        }
        return Object.freeze({
          kind: 'heightSurface',
          orientation: node.orientation,
          profile: validateHeightProfile(node.profile, `${name}.profile`),
        })
      case 'transform': {
        const translation = node.translation === undefined ? [0, 0, 0] : requireTuple(node.translation, 3, `${name}.translation`)
        const rotation = node.rotation === undefined ? [0, 0, 0, 1] : requireTuple(node.rotation, 4, `${name}.rotation`)
        requireUnit(rotation, `${name}.rotation`)
        const scale = node.scale === undefined ? 1 : requirePositive(node.scale, `${name}.scale`)
        return Object.freeze({
          kind: 'transform',
          translation: Object.freeze(translation as unknown as Vec3),
          rotation: Object.freeze(rotation as unknown as Quaternion),
          scale,
          child: validateNode(node.child, `${name}.child`, ancestors),
        })
      }
      case 'union':
      case 'intersection':
      case 'subtract':
        return Object.freeze({
          kind: node.kind,
          a: validateNode(node.a, `${name}.a`, ancestors),
          b: validateNode(node.b, `${name}.b`, ancestors),
        })
      case 'smoothUnion':
        return Object.freeze({
          kind: 'smoothUnion',
          radius: requirePositive(node.radius, `${name}.radius`),
          a: validateNode(node.a, `${name}.a`, ancestors),
          b: validateNode(node.b, `${name}.b`, ancestors),
        })
      default:
        throw new RangeError(`${name}.kind is not a known SDF node kind: ${String((node as { kind?: unknown }).kind)}`)
    }
  } finally {
    ancestors.delete(node)
  }
}

/**
 * Validates an axis aligned box and returns a frozen copy.
 *
 * @param bounds - The box to validate.
 * @param name - Human readable path used in error messages.
 * @returns A validated, frozen snapshot.
 * @throws RangeError unless every component is finite and `min < max` on every axis.
 */
export function validateBounds(bounds: Bounds3, name = 'bounds'): Bounds3 {
  if (typeof bounds !== 'object' || bounds === null) throw new RangeError(`${name} must be an object`)
  const min = requireTuple(bounds.min, 3, `${name}.min`)
  const max = requireTuple(bounds.max, 3, `${name}.max`)
  for (let i = 0; i < 3; i++) {
    if (!((min[i] as number) < (max[i] as number))) throw new RangeError(`${name}.min[${i}] must be less than ${name}.max[${i}]`)
  }
  return Object.freeze({ min: Object.freeze(min as unknown as Vec3), max: Object.freeze(max as unknown as Vec3) })
}

/**
 * Rotates a vector by the inverse of a unit quaternion.
 *
 * @param q - Unit quaternion `[x, y, z, w]`.
 * @param v - Vector to rotate.
 * @returns The rotated vector.
 */
function rotateInverse(q: Quaternion, v: Vec3): Vec3 {
  // Rotation by the conjugate (-x, -y, -z, w): v + 2w(t) + 2 cross(u, t) with t = cross(u, v)
  const ux = -q[0], uy = -q[1], uz = -q[2], w = q[3]
  const tx = 2 * (uy * v[2] - uz * v[1])
  const ty = 2 * (uz * v[0] - ux * v[2])
  const tz = 2 * (ux * v[1] - uy * v[0])
  return [
    v[0] + w * tx + (uy * tz - uz * ty),
    v[1] + w * ty + (uz * tx - ux * tz),
    v[2] + w * tz + (ux * ty - uy * tx),
  ]
}

/**
 * Evaluates an SDF tree at a point on the CPU. This is the reference for the GPU implementation.
 *
 * @param node - A validated tree (see {@link validateSdfNode}).
 * @param p - Local point in scene units.
 * @param timeSeconds - Time in seconds, used by `heightSurface` nodes.
 * @returns Negative inside, zero on the surface, positive outside.
 */
export function evaluateSdf(node: SdfNode, p: Vec3, timeSeconds = 0): number {
  switch (node.kind) {
    case 'sphere':
      return Math.hypot(p[0], p[1], p[2]) - node.radius
    case 'box': {
      const qx = Math.abs(p[0]) - node.halfExtents[0]
      const qy = Math.abs(p[1]) - node.halfExtents[1]
      const qz = Math.abs(p[2]) - node.halfExtents[2]
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0)
    }
    case 'plane':
      return node.normal[0] * p[0] + node.normal[1] * p[1] + node.normal[2] * p[2] - node.offset
    case 'heightSurface': {
      const [u, v, w] = node.orientation === 'xz' ? [p[0], p[2], p[1]] : [p[0], p[1], p[2]]
      return w - evaluateHeight(node.profile, u, v, timeSeconds)
    }
    case 'transform': {
      const t = node.translation ?? [0, 0, 0]
      const s = node.scale ?? 1
      const r = rotateInverse(node.rotation ?? [0, 0, 0, 1], [p[0] - t[0], p[1] - t[1], p[2] - t[2]])
      return evaluateSdf(node.child, [r[0] / s, r[1] / s, r[2] / s], timeSeconds) * s
    }
    case 'union':
      return Math.min(evaluateSdf(node.a, p, timeSeconds), evaluateSdf(node.b, p, timeSeconds))
    case 'intersection':
      return Math.max(evaluateSdf(node.a, p, timeSeconds), evaluateSdf(node.b, p, timeSeconds))
    case 'subtract':
      return Math.max(evaluateSdf(node.a, p, timeSeconds), -evaluateSdf(node.b, p, timeSeconds))
    case 'smoothUnion': {
      const a = evaluateSdf(node.a, p, timeSeconds)
      const b = evaluateSdf(node.b, p, timeSeconds)
      const k = node.radius
      const h = Math.min(Math.max(0.5 + (0.5 * (b - a)) / k, 0), 1)
      return b * (1 - h) + a * h - k * h * (1 - h)
    }
  }
}

/**
 * Returns a string that is equal for two trees exactly when they have the same node kinds,
 * the same connections and the same array lengths, so that only numeric values differ.
 * Generated GPU code can be reused between trees with the same key.
 *
 * @param node - A validated tree.
 * @returns The structure key.
 */
export function sdfStructureKey(node: SdfNode): string {
  switch (node.kind) {
    case 'heightSurface': {
      const map = node.profile.heightMap
      return `h:${node.orientation}:${node.profile.waves.length}:${map ? map.resolution.join('x') : '-'}`
    }
    case 'transform':
      return `t(${sdfStructureKey(node.child)})`
    case 'union':
    case 'intersection':
    case 'subtract':
    case 'smoothUnion':
      return `${node.kind}(${sdfStructureKey(node.a)},${sdfStructureKey(node.b)})`
    default:
      return node.kind
  }
}
