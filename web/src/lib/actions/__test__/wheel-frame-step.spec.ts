import {
  FALLBACK_FPS,
  frameDuration,
  GESTURE_IDLE_MS,
  steppedTime,
  TRACKPAD_PIXELS_PER_FRAME,
  WheelStepAccumulator,
  wheelFrameStep,
} from '$lib/actions/wheel-frame-step';

const wheel = (deltaY: number, init: { deltaMode?: number; wheelDeltaY?: number; timeStamp?: number } = {}) => ({
  deltaX: 0,
  deltaY,
  deltaMode: init.deltaMode ?? 0,
  timeStamp: init.timeStamp ?? 0,
  wheelDeltaY: init.wheelDeltaY,
});

describe('frameDuration', () => {
  it('uses the asset frame rate', () => {
    expect(frameDuration(25)).toBeCloseTo(1 / 25);
    expect(frameDuration(59.94)).toBeCloseTo(1 / 59.94);
  });

  it.each([null, undefined, 0, -1, NaN, Infinity])('falls back to 1/30 s for %s', (fps) => {
    expect(frameDuration(fps)).toBeCloseTo(1 / FALLBACK_FPS);
  });
});

describe('steppedTime', () => {
  const frame = 1 / 25;

  it('moves forward and back by whole frames, landing mid-frame', () => {
    expect(steppedTime(0, 1, frame, 10)).toBeCloseTo(1.5 * frame);
    expect(steppedTime(1.5 * frame, 1, frame, 10)).toBeCloseTo(2.5 * frame);
    expect(steppedTime(2.5 * frame, -1, frame, 10)).toBeCloseTo(1.5 * frame);
    expect(steppedTime(4 * frame, 3, frame, 10)).toBeCloseTo(7.5 * frame);
  });

  it('ten steps forward then ten back return to the same frame', () => {
    let time = 1.234;
    const start = Math.floor(time / frame);
    for (let i = 0; i < 10; i++) {
      time = steppedTime(time, 1, frame, 10);
    }
    expect(Math.floor(time / frame)).toBe(start + 10);
    for (let i = 0; i < 10; i++) {
      time = steppedTime(time, -1, frame, 10);
    }
    expect(Math.floor(time / frame)).toBe(start);
  });

  it('clamps to the first frame', () => {
    expect(steppedTime(0, -1, frame, 10)).toBeCloseTo(0.5 * frame);
    expect(steppedTime(frame, -5, frame, 10)).toBeCloseTo(0.5 * frame);
  });

  it('clamps to the last frame and never past the duration', () => {
    expect(steppedTime(10, 1, frame, 10)).toBeCloseTo(10 - 0.5 * frame);
    expect(steppedTime(9.99, 50, frame, 10)).toBeLessThanOrEqual(10);
    expect(steppedTime(0, 5, 1, 2.2)).toBeLessThanOrEqual(2.2);
  });

  it('one step back from the very end shows the second-to-last frame', () => {
    expect(steppedTime(10, -1, frame, 10)).toBeCloseTo(10 - 1.5 * frame);
    expect(steppedTime(12, -1, frame, 10)).toBeCloseTo(10 - 1.5 * frame);
  });

  it('only clamps the low end when the duration is unknown', () => {
    expect(steppedTime(100, 1, frame, NaN)).toBeCloseTo((2500 + 1.5) * frame);
    expect(steppedTime(0, -1, frame, Infinity)).toBeCloseTo(0.5 * frame);
  });
});

describe('WheelStepAccumulator', () => {
  it('steps one frame per mouse notch, wheel down forward, wheel up back', () => {
    const acc = new WheelStepAccumulator();
    expect(acc.steps(wheel(100, { wheelDeltaY: -120, timeStamp: 0 }))).toBe(1);
    expect(acc.steps(wheel(100, { wheelDeltaY: -120, timeStamp: 10 }))).toBe(1);
    expect(acc.steps(wheel(-100, { wheelDeltaY: 120, timeStamp: 20 }))).toBe(-1);
  });

  it('counts the notches inside a coalesced mouse event', () => {
    expect(new WheelStepAccumulator().steps(wheel(80, { wheelDeltaY: -240 }))).toBe(2);
  });

  it('macOS mouse notch (deltaY 40, wheelDeltaY 120) is one frame, not accumulated', () => {
    const acc = new WheelStepAccumulator();
    expect(acc.steps(wheel(40, { wheelDeltaY: -120 }))).toBe(1);
    expect(acc.steps(wheel(-40, { wheelDeltaY: 120, timeStamp: 5 }))).toBe(-1);
  });

  it('line-mode wheels (Firefox) step once per event regardless of size', () => {
    const acc = new WheelStepAccumulator();
    expect(acc.steps(wheel(3, { deltaMode: 1 }))).toBe(1);
    expect(acc.steps(wheel(-3, { deltaMode: 1, timeStamp: 5 }))).toBe(-1);
  });

  it('accumulates small trackpad deltas, one frame per threshold', () => {
    const acc = new WheelStepAccumulator();
    const steps: number[] = [];
    // One swipe: 30 events of 7 px = 210 px -> 4 frames, not 30.
    for (let i = 0; i < 30; i++) {
      steps.push(acc.steps(wheel(7, { wheelDeltaY: -21, timeStamp: i * 16 })));
    }
    const total = steps.reduce((a, b) => a + b, 0);
    expect(total).toBe(Math.floor(210 / TRACKPAD_PIXELS_PER_FRAME));
    expect(Math.max(...steps)).toBe(1);
  });

  it('keeps a 120-multiple delta inside a trackpad gesture as pixels, not a notch', () => {
    const acc = new WheelStepAccumulator();
    expect(acc.steps(wheel(7, { wheelDeltaY: -7, timeStamp: 0 }))).toBe(0);
    // 7 + 120 = 127 px -> two frames, 27 px carried over.
    expect(acc.steps(wheel(120, { wheelDeltaY: -120, timeStamp: 16 }))).toBe(2);
    expect(acc.steps(wheel(23, { wheelDeltaY: -23, timeStamp: 32 }))).toBe(1);
    // After an idle gap the next notch-sized event is a mouse notch again.
    expect(acc.steps(wheel(120, { wheelDeltaY: -120, timeStamp: 32 + GESTURE_IDLE_MS + 1 }))).toBe(1);
  });

  it('drops the leftover delta on direction change and after an idle gap', () => {
    const acc = new WheelStepAccumulator();
    expect(acc.steps(wheel(45, { timeStamp: 0 }))).toBe(0);
    // Reversal: the 45 px forward does not cancel the backward motion.
    expect(acc.steps(wheel(-45, { timeStamp: 10 }))).toBe(0);
    expect(acc.steps(wheel(-10, { timeStamp: 20 }))).toBe(-1);
    expect(acc.steps(wheel(45, { timeStamp: 30 }))).toBe(0);
    // New gesture after idle: the old 45 px is gone.
    expect(acc.steps(wheel(10, { timeStamp: 30 + GESTURE_IDLE_MS + 1 }))).toBe(0);
  });
});

describe('wheelFrameStep action', () => {
  const setup = (fps: number | null, { paused = false, currentTime = 0, duration = 10 } = {}) => {
    const node = document.createElement('div');
    const menu = document.createElement('media-settings-menu');
    node.append(menu);
    document.body.append(node);
    const video = { paused, currentTime, duration, pause: vi.fn() };
    video.pause.mockImplementation(() => (video.paused = true));
    const action = wheelFrameStep(node, { getVideo: () => video as unknown as HTMLVideoElement, getFps: () => fps });
    const fire = (target: Element, deltaY: number, init: WheelEventInit & { wheelDeltaY?: number } = {}) => {
      const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true, composed: true, ...init });
      // happy-dom ignores modifier keys in the WheelEvent init and has no legacy wheelDeltaY.
      Object.defineProperties(event, {
        wheelDeltaY: { value: init.wheelDeltaY ?? (deltaY > 0 ? -120 : 120) },
        ctrlKey: { value: !!init.ctrlKey },
      });
      target.dispatchEvent(event);
      return event;
    };
    return { node, menu, video, action, fire };
  };

  afterEach(() => {
    document.body.replaceChildren();
  });

  it('ten notches down advance ten frames and pause once; ten up return', () => {
    const { node, video, fire } = setup(25, { currentTime: 1 });
    const start = Math.floor(1 * 25);
    for (let i = 0; i < 10; i++) {
      expect(fire(node, 100).defaultPrevented).toBe(true);
    }
    expect(video.pause).toHaveBeenCalledTimes(1);
    expect(Math.floor(video.currentTime * 25)).toBe(start + 10);
    for (let i = 0; i < 10; i++) {
      fire(node, -100);
    }
    expect(Math.floor(video.currentTime * 25)).toBe(start);
  });

  it('uses 1/30 s when the frame rate is unknown', () => {
    const { node, video, fire } = setup(null, { paused: true });
    fire(node, 100);
    expect(video.currentTime).toBeCloseTo(1.5 / 30);
    expect(video.pause).not.toHaveBeenCalled();
  });

  it('leaves the settings menu, pinch zoom and horizontal swipes alone', () => {
    const { node, menu, video, fire } = setup(25, { currentTime: 1 });
    expect(fire(menu, 100).defaultPrevented).toBe(false);
    expect(fire(node, 100, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(fire(node, 10, { deltaX: 50, wheelDeltaY: -30 }).defaultPrevented).toBe(false);
    expect(video.currentTime).toBe(1);
    expect(video.pause).not.toHaveBeenCalled();
  });

  it('does nothing without a video, and stops listening when destroyed', () => {
    const node = document.createElement('div');
    const action = wheelFrameStep(node, { getVideo: () => undefined, getFps: () => 25 });
    const event = new WheelEvent('wheel', { deltaY: 100, cancelable: true });
    node.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);

    const { node: node2, video, action: action2, fire } = setup(25, { currentTime: 1 });
    action2.destroy();
    expect(fire(node2, 100).defaultPrevented).toBe(false);
    expect(video.currentTime).toBe(1);
    action.destroy();
  });
});
