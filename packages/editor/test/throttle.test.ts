import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { throttle } from "../src/throttle.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("throttle", () => {
  it("runs the first call immediately and coalesces the rest into one trailing call", () => {
    const calls: number[] = [];
    const t = throttle((n: number) => calls.push(n), 50);
    t(1);
    t(2);
    t(3);
    expect(calls).toEqual([1]);
    vi.advanceTimersByTime(50);
    expect(calls).toEqual([1, 3]); // latest args win: never a stale cursor
  });

  it("sends at most one call per interval during a long burst", () => {
    const calls: number[] = [];
    const t = throttle((n: number) => calls.push(n), 50);
    for (let i = 0; i < 100; i++) {
      t(i);
      vi.advanceTimersByTime(5); // 500 ms of input, every 5 ms
    }
    vi.advanceTimersByTime(50);
    expect(calls.length).toBeLessThanOrEqual(11);
    expect(calls.at(-1)).toBe(99);
  });

  it("flush runs the pending call now; cancel drops it", () => {
    const calls: number[] = [];
    const t = throttle((n: number) => calls.push(n), 50);
    t(1);
    t(2);
    t.flush();
    expect(calls).toEqual([1, 2]);
    t(3);
    t.cancel();
    vi.advanceTimersByTime(100);
    expect(calls).toEqual([1, 2]);
  });
});
