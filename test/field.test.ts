/**
 * Unit tests for SDF validation, CPU evaluation and structure keys.
 */
import { describe, expect, it } from 'vitest'
import { evaluateSdf, sdfStructureKey, validateBounds, validateSdfNode, type SdfNode, type SmoothUnionNode } from '../src/field/index.js'

/** Two blended spheres, as in the documentation. */
function merged(half: number): SmoothUnionNode {
  return {
    kind: 'smoothUnion',
    radius: 0.3,
    a: { kind: 'transform', translation: [-half, 0, 0], child: { kind: 'sphere', radius: 0.9 } },
    b: { kind: 'transform', translation: [half, 0, 0], child: { kind: 'sphere', radius: 0.9 } },
  }
}

describe('evaluateSdf', () => {
  it('evaluates primitives with the documented formulas', () => {
    expect(evaluateSdf({ kind: 'sphere', radius: 1 }, [2, 0, 0])).toBeCloseTo(1)
    expect(evaluateSdf({ kind: 'box', halfExtents: [1, 1, 1] }, [0, 0, 0])).toBeCloseTo(-1)
    expect(evaluateSdf({ kind: 'box', halfExtents: [1, 1, 1] }, [2, 2, 1])).toBeCloseTo(Math.SQRT2)
    expect(evaluateSdf({ kind: 'plane', normal: [0, 1, 0], offset: 0.5 }, [3, 2, 1])).toBeCloseTo(1.5)
  })

  it('applies translation, rotation and scale', () => {
    const quarterTurnZ = [0, 0, Math.SQRT1_2, Math.SQRT1_2] as const
    const node = validateSdfNode({
      kind: 'transform',
      translation: [1, 0, 0],
      rotation: quarterTurnZ,
      scale: 2,
      child: { kind: 'box', halfExtents: [1, 0.25, 0.25] },
    })
    // The long axis (x) of the box is rotated onto y and scaled to half length 2.
    expect(evaluateSdf(node, [1, 2, 0])).toBeCloseTo(0)
    expect(evaluateSdf(node, [1, 0, 0])).toBeCloseTo(-0.5)
    expect(evaluateSdf(node, [2.5, 0, 0])).toBeCloseTo(1)
  })

  it('combines with union, intersection, subtract and smoothUnion', () => {
    const a: SdfNode = { kind: 'sphere', radius: 1 }
    const b: SdfNode = { kind: 'transform', translation: [1, 0, 0], child: { kind: 'sphere', radius: 1 } }
    const p = [0.5, 0, 0] as const
    expect(evaluateSdf({ kind: 'union', a, b }, p)).toBeCloseTo(-0.5)
    expect(evaluateSdf({ kind: 'intersection', a, b }, p)).toBeCloseTo(-0.5)
    expect(evaluateSdf({ kind: 'subtract', a, b }, p)).toBeCloseTo(0.5)
    // A smooth union is never above the hard union.
    expect(evaluateSdf(merged(0.6), [0, 0.95, 0])).toBeLessThan(evaluateSdf({ kind: 'union', a: merged(0.6).a, b: merged(0.6).b }, [0, 0.95, 0]))
  })

  it('evaluates height surfaces with time', () => {
    const node: SdfNode = {
      kind: 'heightSurface',
      orientation: 'xz',
      profile: { waves: [{ amplitude: 1, wavelength: 4, direction: [1, 0], speed: 1 }] },
    }
    expect(evaluateSdf(node, [1, 2, 0], 0)).toBeCloseTo(1)
    expect(evaluateSdf(node, [1, 2, 0], 1)).toBeCloseTo(2)
  })
})

describe('validateSdfNode', () => {
  it('fills transform defaults', () => {
    const node = validateSdfNode({ kind: 'transform', child: { kind: 'sphere', radius: 1 } })
    expect(node).toMatchObject({ translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1 })
  })

  it('rejects invalid values and cycles', () => {
    expect(() => validateSdfNode({ kind: 'sphere', radius: 0 })).toThrow(RangeError)
    expect(() => validateSdfNode({ kind: 'plane', normal: [0, 2, 0], offset: 0 })).toThrow(RangeError)
    expect(() => validateSdfNode({ kind: 'box', halfExtents: [1, Number.NaN, 1] })).toThrow(RangeError)
    expect(() => validateSdfNode({ kind: 'transform', rotation: [0, 0, 0, 2], child: { kind: 'sphere', radius: 1 } })).toThrow(RangeError)
    expect(() => validateSdfNode({ kind: 'smoothUnion', radius: -1, a: { kind: 'sphere', radius: 1 }, b: { kind: 'sphere', radius: 1 } })).toThrow(RangeError)
    const loop: { kind: 'union'; a: SdfNode; b: SdfNode } = { kind: 'union', a: { kind: 'sphere', radius: 1 }, b: { kind: 'sphere', radius: 1 } }
    loop.b = loop
    expect(() => validateSdfNode(loop)).toThrow(RangeError)
  })

  it('accepts shared subtrees that are not cycles', () => {
    const s: SdfNode = { kind: 'sphere', radius: 1 }
    expect(() => validateSdfNode({ kind: 'union', a: s, b: s })).not.toThrow()
  })

  it('validates bounds', () => {
    expect(() => validateBounds({ min: [0, 0, 0], max: [1, 1, 1] })).not.toThrow()
    expect(() => validateBounds({ min: [0, 1, 0], max: [1, 1, 1] })).toThrow(RangeError)
  })
})

describe('sdfStructureKey', () => {
  it('ignores numbers but not structure', () => {
    expect(sdfStructureKey(merged(0.6))).toBe(sdfStructureKey(merged(0.9)))
    expect(sdfStructureKey(merged(0.6))).not.toBe(sdfStructureKey({ kind: 'union', a: merged(0.6).a, b: merged(0.6).b }))
  })
})
