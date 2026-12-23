import { afterEach, describe, expect, it, vi } from 'vitest';
import { AWAY_STEP_MS, stepAnimationsWhileAway } from '../src/renderer/src/away-animations';

/** Just enough of a Web Animation: endless or not, its state and its time. */
function animation(iterations: number) {
  const a = {
    playState: 'running' as AnimationPlayState,
    currentTime: 100 as number | null,
    effect: { getTiming: () => ({ iterations }) },
    pause: vi.fn(() => void (a.playState = 'paused')),
    play: vi.fn(() => void (a.playState = 'running')),
  };
  return a;
}

function setup(focused: boolean, animations: ReturnType<typeof animation>[]) {
  const listeners = new Map<string, () => void>();
  const doc = { getAnimations: () => animations as unknown as Animation[], hasFocus: () => focused };
  const win = { addEventListener: (type: string, fn: () => void) => void listeners.set(type, fn), removeEventListener: (type: string) => void listeners.delete(type) };
  const stop = stepAnimationsWhileAway(doc as never, win as never);
  return { fire: (type: string) => listeners.get(type)?.(), stop };
}

afterEach(() => vi.useRealTimers());

describe('endless animations while you are in another app', () => {
  it('step twice a second instead of running, and run smoothly again when you come back', () => {
    vi.useFakeTimers();
    const orb = animation(Infinity);
    const toast = animation(1);
    const { fire, stop } = setup(true, [orb, toast]);
    expect(orb.pause).not.toHaveBeenCalled();
    fire('blur');
    expect(orb.playState).toBe('paused');
    // One-time animations (a toast coming in) are left alone.
    expect(toast.pause).not.toHaveBeenCalled();
    vi.advanceTimersByTime(AWAY_STEP_MS * 3);
    expect(orb.currentTime).toBe(100 + AWAY_STEP_MS * 3);
    fire('focus');
    expect(orb.playState).toBe('running');
    vi.advanceTimersByTime(AWAY_STEP_MS * 2);
    expect(orb.currentTime).toBe(100 + AWAY_STEP_MS * 3);
    stop();
  });

  it('holds animations that start while you are away, and starts away when the window opens unfocused', () => {
    vi.useFakeTimers();
    const list = [animation(Infinity)];
    const { stop } = setup(false, list);
    expect(list[0]!.playState).toBe('paused');
    const later = animation(Infinity);
    list.push(later);
    vi.advanceTimersByTime(AWAY_STEP_MS);
    expect(later.playState).toBe('paused');
    // An animation whose element went away is forgotten.
    list[0]!.playState = 'idle';
    vi.advanceTimersByTime(AWAY_STEP_MS);
    stop();
    expect(later.playState).toBe('running');
    expect(list[0]!.play).not.toHaveBeenCalled();
  });
});
