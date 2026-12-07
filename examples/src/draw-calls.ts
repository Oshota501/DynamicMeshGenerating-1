/**
 * Counts the draw calls that reach the GPU in each render pass, by wrapping the WebGPU draw
 * functions. three.js does not count indirect draws in `renderer.info`, so the instancing examples
 * use this to show that every batch costs one draw call per pass.
 *
 * three.js renders a shadow map when the first object that receives the shadow is drawn, so the
 * shadow pass begins while the main pass is still open. Draws are therefore attributed to the pass
 * encoder that issued them, and a pass that begins inside another one is reported as nested.
 *
 * @packageDocumentation
 */

/** Draw calls of one render pass. */
export interface PassDrawCalls {
  /** All draw calls of the pass. */
  readonly calls: number
  /** How many of them were indirect (the instanced batches with a selection). */
  readonly indirect: number
  /** Whether the pass began while another pass was open (three.js shadow map passes do). */
  readonly nested: boolean
}

/** The draw function names of `GPURenderPassEncoder`. */
const DRAW_FUNCTIONS = ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect'] as const

/** Mutable record of one pass. */
interface PassRecord {
  /** See {@link PassDrawCalls.calls}. */
  calls: number
  /** See {@link PassDrawCalls.indirect}. */
  indirect: number
  /** See {@link PassDrawCalls.nested}. */
  nested: boolean
}

/** Records draw calls per render pass while recording is on. */
export class DrawCallCounter {
  /** Passes of the current recording, in the order they began, or `null` while not recording. */
  private passes: PassRecord[] | null = null
  /** The record of each open pass encoder. */
  private readonly records = new WeakMap<object, PassRecord>()
  /** Number of passes currently open. */
  private open = 0

  /**
   * Installs the wrappers. Create one counter per page.
   *
   * @throws Error when the browser has no WebGPU.
   */
  constructor() {
    const gpu = globalThis as unknown as Record<string, { prototype: Record<string, (...args: unknown[]) => unknown> } | undefined>
    const encoder = gpu.GPURenderPassEncoder?.prototype
    const commands = gpu.GPUCommandEncoder?.prototype
    if (!encoder || !commands) throw new Error('WebGPU is not available')
    const records = this.records
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const counter = this
    for (const name of DRAW_FUNCTIONS) {
      const original = encoder[name] as (...args: unknown[]) => unknown
      encoder[name] = function (this: object, ...args: unknown[]) {
        const record = records.get(this)
        if (record) {
          record.calls += 1
          if (name.endsWith('Indirect')) record.indirect += 1
        }
        return original.apply(this, args)
      }
    }
    const end = encoder.end as (...args: unknown[]) => unknown
    encoder.end = function (this: object, ...args: unknown[]) {
      counter.open = Math.max(0, counter.open - 1)
      return end.apply(this, args)
    }
    const begin = commands.beginRenderPass as (...args: unknown[]) => object
    commands.beginRenderPass = function (this: unknown, ...args: unknown[]) {
      const pass = begin.apply(this, args)
      const record: PassRecord = { calls: 0, indirect: 0, nested: counter.open > 0 }
      counter.open += 1
      if (counter.passes) {
        counter.passes.push(record)
        records.set(pass, record)
      }
      return pass
    }
  }

  /** Starts recording; call right before `renderer.render()`. */
  begin(): void {
    this.passes = []
  }

  /**
   * Stops recording; call right after `renderer.render()`.
   *
   * @returns The draw calls of every pass that began during the recording, in order.
   */
  end(): readonly PassDrawCalls[] {
    const passes = this.passes ?? []
    this.passes = null
    return passes.map((p) => ({ ...p }))
  }
}

/** Indirect draws in the main pass that are not instance batches, such as an SDF mesh. */
export interface OtherIndirectDraws {
  /** How many of the main pass's indirect draws are not batches. */
  readonly count: number
  /** What they are, e.g. `local SDF mesh`. */
  readonly label: string
}

/**
 * Describes the passes of one frame for an overlay: the shadow passes (nested), the main pass (the
 * outermost pass with indirect draws) and the rest.
 *
 * @param passes - Passes from {@link DrawCallCounter.end}.
 * @param other - Indirect draws of the main pass that are not instance batches; they are listed apart.
 * @returns A line such as `main 6 draws (4 instanced batches) · shadow 4 draws (4 instanced batches)`.
 */
export function describePasses(passes: readonly PassDrawCalls[], other?: OtherIndirectDraws): string {
  const main = passes.filter((p) => !p.nested && p.indirect > 0).sort((a, b) => b.calls - a.calls)[0]
  const parts: string[] = []
  const label = (p: PassDrawCalls, name: string, extra: OtherIndirectDraws | undefined): string => {
    const extraCount = extra ? Math.min(extra.count, p.indirect) : 0
    const batches = p.indirect - extraCount
    const tail = extraCount > 0 ? ` + ${extraCount} ${extra?.label ?? ''}` : ''
    return `${name} ${p.calls} draw${p.calls === 1 ? '' : 's'} (${batches} instanced batch${batches === 1 ? '' : 'es'}${tail})`
  }
  if (main) parts.push(label(main, 'main', other))
  for (const p of passes) if (p.nested && p.calls > 0) parts.push(label(p, 'shadow', undefined))
  const others = passes.filter((p) => p !== main && !p.nested).reduce((n, p) => n + p.calls, 0)
  if (others) parts.push(`other passes ${others} draw${others === 1 ? '' : 's'}`)
  return parts.join(' · ')
}
