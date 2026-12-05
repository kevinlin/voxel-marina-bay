/** The simulation always advances in these fixed steps, in real time (accumulator) and in `advance()` alike. */
export const STEP = 1 / 60;
/** `frameTimes()` keeps this many real requestAnimationFrame deltas. */
export const FRAME_HISTORY = 1200;
/** The cap on the delta passed to rendering. */
export const MAX_FRAME = 0.1;
export const MAX_STEPS_PER_FRAME = 2;
/** `advance()` hands the thread back to the browser after this many steps so the page stays alive. */
const YIELD_EVERY = 30;
const EPS = 1e-6;

export interface LoopOptions {
  /** One fixed simulation step of `STEP` seconds. */
  step(dt: number): void;
  /** Once per animation frame, after the frame's steps. `frameDt` is the real time since the previous frame, seconds. */
  render?(frameDt: number, now: number): void;
  /** True while a worker reply the next step depends on is still outstanding. */
  busy?(): boolean;
  /** Resolves when no such reply is outstanding any more. */
  settle?(): Promise<void>;
  raf?(cb: (t: number) => void): number;
  caf?(id: number): void;
  /** Gives the thread back between batches of `advance()` steps. */
  yieldThread?(): Promise<void>;
}

/**
 * Fixed-step game loop. Real time: every requestAnimationFrame adds the elapsed time to an accumulator, runs whole
 * `STEP`s out of it, then renders once. `advance(seconds)` runs exactly round(seconds x 60) steps back to back,
 * awaiting the worker whenever a step's reply is still in flight, and keeps the real-time loop from stepping at the
 * same time. The frame-time ring buffer records the raw rAF deltas.
 *
 * `capture()` switches to the capture clock for the rest of the page's life: rAF then neither steps nor renders, and
 * every `stepFrame()` is one fixed step and one render with a frame delta of exactly `STEP`. Until `capture()` is
 * called, nothing here behaves differently.
 */
export class GameLoop {
  /** Fixed steps run so far, real-time and advance() together. */
  steps = 0;

  private readonly times = new Float64Array(FRAME_HISTORY);
  private head = 0; // next write index
  private count = 0;
  private acc = 0;
  private last: number | undefined;
  private running = false;
  private rafId = 0;
  private holds = 0;
  private capturing = false;
  private frames: Promise<void> = Promise.resolve(); // tail of the stepFrame() queue

  constructor(private readonly opts: LoopOptions) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = undefined;
    this.acc = 0;
    this.rafId = this.raf()(this.frame);
  }

  stop(): void {
    this.running = false;
    (this.opts.caf ?? ((id: number) => cancelAnimationFrame(id)))(this.rafId);
  }

  /** The last `FRAME_HISTORY` real rAF deltas in ms, oldest first. */
  frameTimes(): number[] {
    const out = new Array<number>(this.count);
    const first = (this.head - this.count + FRAME_HISTORY) % FRAME_HISTORY;
    for (let i = 0; i < this.count; i++) out[i] = this.times[(first + i) % FRAME_HISTORY];
    return out;
  }

  /** Runs round(seconds x 60) fixed steps. Resolves once the last step's worker reply (if any) has been applied. */
  async advance(seconds: number): Promise<void> {
    const n = Math.max(0, Math.round(seconds * 60));
    const { busy, settle } = this.opts;
    this.holds++;
    try {
      for (let i = 0; i < n; i++) {
        if (busy?.()) await settle?.();
        this.runStep();
        if ((i + 1) % YIELD_EVERY === 0) await (this.opts.yieldThread ?? yieldThread)();
      }
      if (busy?.()) await settle?.();
    } finally {
      this.holds--;
    }
  }

  /** Hands the clock to `stepFrame()`: from now on the rAF callback only records its delta. There is no way back. */
  capture(): void {
    this.capturing = true;
    this.acc = 0;
  }

  /**
   * One capture frame: wait for any worker reply still outstanding, run one fixed step, wait for the replies that
   * step queued, then render once with a frame delta of exactly `STEP`. Resolves after the render. Calls queue up and
   * run one at a time. Rejects (and runs nothing) before `capture()`.
   */
  stepFrame(): Promise<void> {
    if (!this.capturing) return Promise.reject(new Error('stepFrame() needs capture() first'));
    const run = async () => {
      const { busy, settle, render } = this.opts;
      if (busy?.()) await settle?.();
      this.runStep();
      if (busy?.()) await settle?.();
      render?.(STEP, performance.now());
    };
    const done = this.frames.then(run);
    this.frames = done.catch(() => undefined); // a failed frame must not block the next one
    return done;
  }

  private raf(): (cb: (t: number) => void) => number {
    return this.opts.raf ?? ((cb) => requestAnimationFrame(cb));
  }

  private runStep(): void {
    this.steps++;
    this.opts.step(STEP);
  }

  private readonly frame = (now: number): void => {
    if (!this.running) return;
    this.rafId = this.raf()(this.frame); // schedule first: a throwing step or render must not stop the loop
    let delta = 0;
    if (this.last !== undefined) {
      delta = now - this.last;
      this.times[this.head] = delta;
      this.head = (this.head + 1) % FRAME_HISTORY;
      if (this.count < FRAME_HISTORY) this.count++;
      if (this.capturing) {
        // the capture clock owns stepping and rendering: this callback only keeps the real rAF deltas
      } else if (this.holds === 0) {
        this.acc = Math.min(this.acc + delta / 1000, STEP * MAX_STEPS_PER_FRAME);
        while (this.acc >= STEP - EPS) {
          this.acc -= STEP;
          this.runStep();
        }
      } else {
        this.acc = 0; // advance() owns the stepping right now
      }
    }
    this.last = now;
    if (this.capturing) return;
    this.opts.render?.(Math.min(delta / 1000, MAX_FRAME), now);
  };
}

const yieldThread = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
