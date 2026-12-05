/** Minimal slice of WebGLRenderer that Quality needs (lets tests pass a fake). */
export interface PixelRatioTarget {
  setPixelRatio(value: number): void;
}

export interface QualityOptions {
  /** Defaults to window.devicePixelRatio (1 outside a browser). */
  devicePixelRatio?: number;
  /** Lower bound for the render scale. */
  min?: number;
  /** Upper bound is min(devicePixelRatio, maxScale). */
  maxScale?: number;
  /** Called when ambient occlusion should switch on or off. It starts on and is not called for that initial state. */
  ao?: (on: boolean) => void;
}

const STEP = 0.05;
const WINDOW_S = 0.5; // decision window
const SLOW_MS = 18.2; // average above this misses 55 fps -> lower the render scale
const FAST_MS = 17.4; // average at or below this holds 60 fps -> may try a higher render scale
const HITCH_S = 0.1; // frames longer than this are hitches (tab switch, GC), not load
const UP_DELAY_MIN_S = 3;
const UP_DELAY_MAX_S = 60;
const FAILED_UPGRADE_S = 6; // a downgrade this soon after an upgrade means the upgrade did not hold
const PROVEN_UPGRADE_S = 12; // an upgrade that survived this long halves the back-off again

const quantise = (v: number) => Math.round(v / STEP) * STEP;

/**
 * Adaptive render scale. Feed it the frame time (seconds) every frame with sample(dt).
 *
 * Down: when the average over a half-second window misses 55 fps, first switch ambient occlusion off (the cheapest
 * thing to lose; the scale is untouched); if it is already off, scale by sqrt(16 ms / average) (pixel count is
 * proportional to scale squared), in 0.05 steps. Up: one step after the average has held 60 fps for `upDelay`
 * seconds since the last change: a 0.05 higher scale, or, once the scale is at its maximum, AO back on. Every downgrade
 * that follows an upgrade within 6 s doubles `upDelay` (up to 60 s), so a GPU that sits right at the limit does not
 * flip between two states every few seconds.
 * Nothing is allocated per frame.
 */
export class Quality {
  readonly minRatio: number;
  readonly maxRatio: number;
  private ratio: number;
  private acc = 0;
  private sum = 0;
  private n = 0;
  private sinceChange = 0;
  private sinceUp = Infinity;
  private upDelay = UP_DELAY_MIN_S;
  private aoOn = true;
  private pinned = false;

  constructor(
    private readonly renderer: PixelRatioTarget,
    private readonly opts: QualityOptions = {},
  ) {
    const dpr = opts.devicePixelRatio ?? (typeof window !== 'undefined' ? window.devicePixelRatio : 1) ?? 1;
    this.minRatio = opts.min ?? 0.6;
    this.maxRatio = Math.max(this.minRatio, Math.min(dpr, opts.maxScale ?? 1.5));
    this.ratio = this.clamp(quantise(Math.min(this.maxRatio, 1.25)));
    this.renderer.setPixelRatio(this.ratio);
  }

  get pixelRatio(): number {
    return this.ratio;
  }

  /** Whether ambient occlusion should be drawn. */
  get ao(): boolean {
    return this.aoOn;
  }

  /**
   * Capture: ambient occlusion on, the render scale exactly `ratio` (not clamped to the display's ratio), and no
   * adaptation from now on. `sample()` then does nothing, for the life of this object.
   */
  pin(ratio = 1): void {
    this.pinned = true;
    if (!this.aoOn) this.setAo(true);
    this.ratio = ratio;
    this.renderer.setPixelRatio(ratio);
  }

  sample(dt: number): void {
    if (this.pinned) return;
    this.sinceChange += dt;
    this.sinceUp += dt;
    this.acc += dt;
    if (dt <= HITCH_S) {
      this.sum += dt;
      this.n++;
    }
    if (this.acc < WINDOW_S) return;
    const avgMs = this.n > 0 ? (this.sum / this.n) * 1000 : 0;
    this.acc = this.sum = this.n = 0;
    if (avgMs === 0) return;

    if (avgMs > SLOW_MS) {
      if (this.sinceUp < FAILED_UPGRADE_S) this.upDelay = Math.min(this.upDelay * 2, UP_DELAY_MAX_S);
      if (this.aoOn) this.setAo(false);
      else {
        const scaled = this.ratio * Math.min(0.95, Math.max(0.7, Math.sqrt(16 / avgMs)));
        this.set(Math.min(quantise(scaled), this.ratio - STEP));
      }
      this.sinceUp = Infinity; // this upgrade (if any) has been judged; further drops are not new failures
    } else if (avgMs <= FAST_MS && this.sinceChange >= this.upDelay && (this.ratio < this.maxRatio || !this.aoOn)) {
      if (this.ratio < this.maxRatio) this.set(this.ratio + STEP);
      else this.setAo(true);
      this.sinceUp = 0;
    }
    if (this.sinceUp >= PROVEN_UPGRADE_S && this.sinceUp - WINDOW_S < PROVEN_UPGRADE_S) {
      this.upDelay = Math.max(UP_DELAY_MIN_S, this.upDelay / 2);
    }
  }

  private clamp(v: number): number {
    return Math.min(this.maxRatio, Math.max(this.minRatio, v));
  }

  private setAo(on: boolean): void {
    this.sinceChange = 0;
    this.aoOn = on;
    this.opts.ao?.(on);
  }

  private set(v: number): void {
    const next = this.clamp(quantise(v));
    this.sinceChange = 0;
    if (next === this.ratio) return;
    this.ratio = next;
    this.renderer.setPixelRatio(next);
  }
}
