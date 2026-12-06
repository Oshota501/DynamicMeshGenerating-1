/**
 * Unit tests for the grassland example's still requests: the request queue and the renderer state
 * restored by `renderStill` (issue #5).
 */
import { describe, expect, it } from 'vitest'
import type { PerspectiveCamera, Vector2, WebGPURenderer } from 'three/webgpu'
import { StillQueue, renderStill, type StillSize } from '../examples/src/grassland/index.js'

/**
 * Lets every pending promise callback run.
 *
 * @returns A promise fulfilled on the next macrotask.
 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Reports whether a promise has settled, without waiting for it.
 *
 * @param promise - Promise to inspect.
 * @returns `'fulfilled'`, `'rejected'` or `'pending'` after pending callbacks have run.
 */
async function state(promise: Promise<unknown>): Promise<'fulfilled' | 'rejected' | 'pending'> {
  let result: 'fulfilled' | 'rejected' | 'pending' = 'pending'
  void promise.then(
    () => (result = 'fulfilled'),
    () => (result = 'rejected'),
  )
  await flush()
  return result
}

/**
 * Builds a task that renders a still into a text such as `"160x100"`.
 *
 * @param log - Receives the size of every started still.
 * @returns The task.
 */
function describeStill(log: string[]): (size: StillSize) => Promise<string> {
  return async ({ width, height }) => {
    log.push(`${width}x${height}`)
    return `${width}x${height}`
  }
}

describe('StillQueue', () => {
  it('settles two requests made in the same frame, in order', async () => {
    const queue = new StillQueue<string>()
    const settled: string[] = []
    const first = queue.request(160, 100)
    const second = queue.request(320, 200)
    void first.then((value) => settled.push(`first ${value}`))
    void second.then((value) => settled.push(`second ${value}`))
    expect(queue.pending).toBe(2)

    const started: string[] = []
    // Frame 1 starts the first request only.
    expect(queue.runNext(describeStill(started))).toBe(true)
    expect(started).toEqual(['160x100'])
    // The first request is still in progress, so nothing else starts in the same frame.
    expect(queue.runNext(describeStill(started))).toBe(false)
    await expect(first).resolves.toBe('160x100')
    expect(await state(second)).toBe('pending')
    // Frame 2 starts the second request.
    expect(queue.runNext(describeStill(started))).toBe(true)
    await expect(second).resolves.toBe('320x200')
    expect(started).toEqual(['160x100', '320x200'])
    expect(settled).toEqual(['first 160x100', 'second 320x200'])
    expect(queue.pending).toBe(0)
    expect(queue.busy).toBe(false)
    expect(queue.runNext(describeStill(started))).toBe(false)
  })

  it('waits for a request in progress before starting the next', async () => {
    const queue = new StillQueue<string>()
    let finish: (value: string) => void = () => undefined
    const first = queue.request(160, 100)
    const second = queue.request(160, 100)
    expect(queue.runNext(() => new Promise<string>((resolve) => (finish = resolve)))).toBe(true)
    expect(queue.busy).toBe(true)
    // Encoding takes several frames; the next request waits meanwhile.
    expect(queue.runNext(() => 'too early')).toBe(false)
    await flush()
    expect(queue.runNext(() => 'too early')).toBe(false)
    finish('first')
    await expect(first).resolves.toBe('first')
    expect(queue.busy).toBe(false)
    expect(queue.runNext(() => 'second')).toBe(true)
    await expect(second).resolves.toBe('second')
  })

  it('rejects a failing request and still renders the next one', async () => {
    const queue = new StillQueue<string>()
    const throwing = queue.request(160, 100)
    const rejecting = queue.request(160, 100)
    const fine = queue.request(160, 100)
    const failure = new Error('device lost')

    // A synchronous throw from the task rejects only its own request.
    expect(
      queue.runNext(() => {
        throw failure
      }),
    ).toBe(true)
    await expect(throwing).rejects.toBe(failure)
    expect(queue.busy).toBe(false)

    // So does a rejected promise.
    expect(queue.runNext(() => Promise.reject(new Error('PNG encoding failed')))).toBe(true)
    await expect(rejecting).rejects.toThrow('PNG encoding failed')

    expect(queue.runNext(() => 'ok')).toBe(true)
    await expect(fine).resolves.toBe('ok')
  })

  it('rejects sizes that cannot be rendered without queueing them', async () => {
    const queue = new StillQueue<string>({ maxDimension: 8192 })
    await expect(queue.request(0, 100)).rejects.toBeInstanceOf(RangeError)
    await expect(queue.request(160.5, 100)).rejects.toThrow('positive whole number')
    await expect(queue.request(160, Number.NaN)).rejects.toThrow('positive whole number')
    await expect(queue.request(16384, 8192)).rejects.toThrow('exceeds the largest texture size of the device (8192)')
    expect(queue.pending).toBe(0)
    const accepted = queue.request(8192, 4608)
    expect(queue.pending).toBe(1)
    expect(queue.runNext(({ width, height }) => `${width}x${height}`)).toBe(true)
    await expect(accepted).resolves.toBe('8192x4608')
  })
})

/** Renderer and camera state that `renderStill` changes and must restore. */
interface FakeState {
  /** Drawing buffer size in CSS pixels. */
  width: number
  /** Drawing buffer height in CSS pixels. */
  height: number
  /** Device pixel ratio. */
  pixelRatio: number
  /** Camera aspect ratio. */
  aspect: number
  /** Camera aspect ratio when the projection matrix was last updated. */
  projectedAspect: number
}

/** Stand-ins for the renderer and the camera, with the state they share. */
interface Fakes {
  /** Renderer with only the members `renderStill` uses. */
  readonly renderer: WebGPURenderer
  /** Camera with only the members `renderStill` uses. */
  readonly camera: PerspectiveCamera
  /** Current state of both. */
  readonly state: FakeState
}

/**
 * Builds a stand-in for the renderer and the camera that records the state `renderStill` changes.
 *
 * @param encode - Result handed to the `toBlob` callback; `null` simulates a failed encoding.
 * @returns The fakes and their state.
 */
function fakes(encode: Blob | null = new Blob(['png'], { type: 'image/png' })): Fakes {
  const state: FakeState = { width: 800, height: 600, pixelRatio: 2, aspect: 800 / 600, projectedAspect: 800 / 600 }
  const renderer = {
    getSize: (target: Vector2) => target.set(state.width, state.height),
    getPixelRatio: () => state.pixelRatio,
    setDrawingBufferSize: (width: number, height: number, pixelRatio: number) => {
      state.width = width
      state.height = height
      state.pixelRatio = pixelRatio
    },
    domElement: {
      toBlob: (callback: (blob: Blob | null) => void) => setTimeout(() => callback(encode), 0),
    },
  }
  const camera = {
    get aspect() {
      return state.aspect
    },
    set aspect(value: number) {
      state.aspect = value
    },
    updateProjectionMatrix: () => {
      state.projectedAspect = state.aspect
    },
  }
  return { renderer: renderer as unknown as WebGPURenderer, camera: camera as unknown as PerspectiveCamera, state }
}

describe('renderStill', () => {
  it('renders at the requested size and restores the renderer and the camera', async () => {
    const { renderer, camera, state } = fakes()
    const seen: FakeState[] = []
    const png = renderStill({ renderer, camera, width: 160, height: 100, render: () => seen.push({ ...state }) })
    // Restored synchronously, before the PNG has been encoded.
    expect(state).toEqual({ width: 800, height: 600, pixelRatio: 2, aspect: 800 / 600, projectedAspect: 800 / 600 })
    expect(seen).toEqual([{ width: 160, height: 100, pixelRatio: 1, aspect: 1.6, projectedAspect: 1.6 }])
    await expect(png).resolves.toBeInstanceOf(Blob)
  })

  it('restores the renderer and the camera when rendering throws', async () => {
    const { renderer, camera, state } = fakes()
    const failure = new Error('render failed')
    const png = renderStill({
      renderer,
      camera,
      width: 160,
      height: 100,
      render: () => {
        throw failure
      },
    })
    await expect(png).rejects.toBe(failure)
    expect(state).toEqual({ width: 800, height: 600, pixelRatio: 2, aspect: 800 / 600, projectedAspect: 800 / 600 })
  })

  it('rejects when the canvas cannot be encoded', async () => {
    const { renderer, camera, state } = fakes(null)
    await expect(renderStill({ renderer, camera, width: 160, height: 100, render: () => undefined })).rejects.toThrow(
      'PNG encoding failed',
    )
    expect(state.width).toBe(800)
    expect(state.pixelRatio).toBe(2)
  })
})
