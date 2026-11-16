// Fork: mouse-wheel frame stepping for the video viewer.
// Wheel down = one frame forward, wheel up = one frame back, pausing playback on the first step.

export const FALLBACK_FPS = 30;
/** Trackpad pixels per frame: one swipe gives a handful of frames, not dozens. */
export const TRACKPAD_PIXELS_PER_FRAME = 50;
/** A pause this long (ms) ends a trackpad gesture and drops its leftover delta. */
export const GESTURE_IDLE_MS = 250;
/** Chromium/WebKit report a mouse wheel notch as a multiple of 120 in the legacy `wheelDeltaY`. */
const WHEEL_DELTA_PER_NOTCH = 120;

export const frameDuration = (fps: number | null | undefined) =>
  1 / (fps && Number.isFinite(fps) && fps > 0 ? fps : FALLBACK_FPS);

/**
 * Time to seek to after moving `steps` frames from `currentTime`.
 * Lands in the middle of the target frame so the decoder shows that frame regardless of
 * timestamp rounding, and stays inside 0..duration.
 */
export const steppedTime = (currentTime: number, steps: number, frame: number, duration: number) => {
  const hasDuration = Number.isFinite(duration) && duration > 0;
  const lastIndex = hasDuration ? Math.max(0, Math.ceil(duration / frame - 1e-6) - 1) : Infinity;
  const clamp = (index: number) => Math.min(Math.max(index, 0), lastIndex);
  // Clamp the start too: at the very end (currentTime === duration) the frame on screen is the last one.
  const clamped = clamp(clamp(Math.floor(currentTime / frame + 1e-6)) + steps);
  const time = (clamped + 0.5) * frame;
  return hasDuration ? Math.min(time, duration) : time;
};

type WheelLike = Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'timeStamp'> & { wheelDeltaY?: number };

/** Turns wheel events into whole frame steps (positive = forward). */
export class WheelStepAccumulator {
  private pending = 0;
  private lastTime = -Infinity;
  /** Inside a smooth (trackpad) gesture, a delta that happens to be a multiple of 120 is still pixels. */
  private smooth = false;

  steps(event: WheelLike): number {
    const idle = event.timeStamp - this.lastTime > GESTURE_IDLE_MS;
    this.lastTime = event.timeStamp;
    if (idle) {
      this.smooth = false;
    }

    // Line or page mode (Firefox mouse wheel): one notch per event.
    if (event.deltaMode !== 0) {
      this.pending = 0;
      this.smooth = false;
      return Math.sign(event.deltaY);
    }

    // Mouse wheel in Chromium/WebKit: count notches (coalesced events can carry several).
    const legacy = event.wheelDeltaY;
    if (!this.smooth && legacy && legacy % WHEEL_DELTA_PER_NOTCH === 0) {
      this.pending = 0;
      return -legacy / WHEEL_DELTA_PER_NOTCH;
    }

    // Trackpad / smooth deltas: accumulate, one frame per threshold.
    this.smooth = true;
    if (idle || Math.sign(event.deltaY) !== Math.sign(this.pending)) {
      this.pending = 0;
    }
    this.pending += event.deltaY;
    const steps = Math.trunc(this.pending / TRACKPAD_PIXELS_PER_FRAME) || 0; // `|| 0` turns -0 into 0
    this.pending -= steps * TRACKPAD_PIXELS_PER_FRAME;
    return steps;
  }
}

export type WheelFrameStepOptions = {
  getVideo: () => HTMLVideoElement | undefined;
  getFps: () => number | null | undefined;
};

/** Elements inside the player whose own wheel behaviour must stay untouched (scrollable menus). */
const isExempt = (event: Event) =>
  event.composedPath().some((element) => element instanceof Element && element.localName === 'media-settings-menu');

export const wheelFrameStep = (node: HTMLElement, options: WheelFrameStepOptions) => {
  let current = options;
  const accumulator = new WheelStepAccumulator();

  const onWheel = (event: WheelEvent) => {
    const video = current.getVideo();
    // Pinch-zoom (ctrlKey), horizontal swipes and open menus keep their default behaviour.
    if (!video || event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || isExempt(event)) {
      return;
    }

    // No stopPropagation: activity trackers (e.g. the vault idle lock) still see the wheel.
    event.preventDefault();

    const steps = accumulator.steps(event as WheelLike);
    if (steps === 0) {
      return;
    }

    if (!video.paused) {
      video.pause();
    }
    video.currentTime = steppedTime(video.currentTime, steps, frameDuration(current.getFps()), video.duration);
  };

  node.addEventListener('wheel', onWheel, { passive: false });

  return {
    update(next: WheelFrameStepOptions) {
      current = next;
    },
    destroy() {
      node.removeEventListener('wheel', onWheel);
    },
  };
};
