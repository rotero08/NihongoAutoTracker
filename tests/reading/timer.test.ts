// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimerEngine } from '@/lib/utils/timer';

let timer: TimerEngine;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  timer.destroy();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

const secs = () => Math.round(timer.getTotal() / 1000);
const advance = (s: number) => vi.advanceTimersByTime(s * 1000);

describe('reading timer', () => {
  it('pauses after a while without input, and input starts it again', () => {
    timer = new TimerEngine({ idleAfterMs: () => 5 * 60_000 });
    advance(400);
    expect(timer.getIsPaused()).toBe(true);
    expect(secs()).toBe(60);
    document.body.dispatchEvent(new Event('scroll', { bubbles: false }));
    advance(10);
    expect(secs()).toBe(70);
  });

  it('does not resume from input on its own button, so a click on play starts it', () => {
    timer = new TimerEngine({ idleAfterMs: () => 5 * 60_000 });
    advance(400);
    document.body.innerHTML = '<div id="nt-overlay"><button></button></div>';
    document.querySelector('button')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(timer.getIsPaused()).toBe(true);
  });

  it('stays paused when the user paused it', () => {
    timer = new TimerEngine();
    advance(5);
    timer.pause(true);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    advance(5);
    expect(secs()).toBe(5);
    expect(timer.isUserPaused()).toBe(true);
  });

  it('gives a selection log only the time not used before', () => {
    timer = new TimerEngine();
    advance(120);
    expect(timer.getUnconsumed()).toBe(120_000);
    timer.consume(120_000);
    advance(30);
    expect(timer.getUnconsumed()).toBe(30_000);
    timer.setMs(10_000);
    expect(timer.getUnconsumed()).toBe(10_000);
  });
});
