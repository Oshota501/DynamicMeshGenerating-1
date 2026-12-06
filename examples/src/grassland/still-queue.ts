/**
 * Queue of still requests: requests made between two animation frames wait in order, and the frame
 * loop renders them one at a time. The queue touches neither the DOM nor the GPU.
 *
 * @packageDocumentation
 */

/** Size of a requested still. */
export interface StillSize {
  /** Image width in pixels. */
  readonly width: number
  /** Image height in pixels. */
  readonly height: number
}

/** Options for {@link StillQueue}. */
export interface StillQueueOptions {
  /** Largest accepted width or height in pixels, usually the device's `maxTextureDimension2D`. Unlimited when omitted. */
  readonly maxDimension?: number
}

/** A request waiting in a {@link StillQueue}, with the functions that settle the caller's promise. */
interface QueuedStill<T> extends StillSize {
  /** Fulfils the caller's promise. */
  readonly resolve: (value: T) => void
  /** Rejects the caller's promise. */
  readonly reject: (error: unknown) => void
}

/**
 * First-in, first-out queue of still requests. {@link StillQueue.request} may be called any number of
 * times, also several times before the next animation frame: every request gets a promise of its own
 * that settles exactly once, in the order the requests were made. The frame loop calls
 * {@link StillQueue.runNext} once per frame, which starts the oldest request when no other request is
 * in progress. A request whose task throws or rejects is rejected with that error, and the queue moves
 * on to the next request.
 *
 * @typeParam T - Result of one still, for example a PNG blob.
 */
export class StillQueue<T> {
  /** Requests waiting to be started, oldest first. */
  private readonly waiting: QueuedStill<T>[] = []
  /** Largest accepted width or height in pixels. */
  private readonly maxDimension: number
  /** Whether a request has been started and has not settled yet. */
  private running = false

  /**
   * Creates an empty queue.
   *
   * @param options - Size limit for requests.
   */
  constructor(options: StillQueueOptions = {}) {
    this.maxDimension = options.maxDimension ?? Number.POSITIVE_INFINITY
  }

  /** Number of requests waiting to be started, not counting the one in progress. */
  get pending(): number {
    return this.waiting.length
  }

  /** Whether a request has been started and has not settled yet. */
  get busy(): boolean {
    return this.running
  }

  /**
   * Queues a still. It is started by a later call to {@link StillQueue.runNext}, after every request
   * made before it has settled.
   *
   * @param width - Image width in pixels.
   * @param height - Image height in pixels.
   * @returns The result of the task that renders this request. Rejects with a `RangeError` right away
   *   when the size is not a positive whole number of pixels or exceeds the size limit, and with the
   *   task's error when rendering fails.
   */
  request(width: number, height: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const problem = sizeProblem(width, height, this.maxDimension)
      if (problem) {
        reject(new RangeError(problem))
        return
      }
      this.waiting.push({ width, height, resolve, reject })
    })
  }

  /**
   * Starts the oldest waiting request, unless a request is still in progress. Call it once per
   * animation frame: the task is called synchronously, so it runs inside the current frame.
   *
   * @param task - Renders and encodes one still. A synchronous throw counts as a failure, like a rejection.
   * @returns Whether a request was started in this call; the caller may skip its normal frame then.
   */
  runNext(task: (size: StillSize) => T | PromiseLike<T>): boolean {
    if (this.running) return false
    const next = this.waiting.shift()
    if (!next) return false
    this.running = true
    // An async function calls the task right away and turns a synchronous throw into a rejection.
    const run = async (): Promise<T> => task({ width: next.width, height: next.height })
    run().then(
      (value) => {
        this.running = false
        next.resolve(value)
      },
      (error: unknown) => {
        this.running = false
        next.reject(error)
      },
    )
    return true
  }
}

/**
 * Explains why a still size cannot be rendered.
 *
 * @param width - Requested width.
 * @param height - Requested height.
 * @param maxDimension - Largest accepted width or height.
 * @returns The reason, or `null` when the size is acceptable.
 */
function sizeProblem(width: number, height: number, maxDimension: number): string | null {
  if (!isPixelCount(width) || !isPixelCount(height)) {
    return `a still needs a positive whole number of pixels in each direction, got ${width}×${height}`
  }
  if (width > maxDimension || height > maxDimension) {
    return `a still of ${width}×${height} exceeds the largest texture size of the device (${maxDimension})`
  }
  return null
}

/**
 * Tells whether a value is a positive whole number of pixels.
 *
 * @param value - Value to check.
 * @returns Whether the value is a positive safe integer.
 */
function isPixelCount(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}
