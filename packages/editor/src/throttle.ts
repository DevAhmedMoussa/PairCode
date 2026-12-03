export type Throttled<A extends unknown[]> = {
  (...args: A): void;
  /** Run the pending trailing call now, if any. */
  flush(): void;
  cancel(): void;
};

/**
 * Leading + trailing throttle that coalesces: the first call runs immediately, then at most
 * one call per `ms`, always with the latest arguments. Used for awareness (spec: 50 ms), so
 * a burst of cursor moves sends the first and the last position, never a stale one.
 */
export function throttle<A extends unknown[]>(fn: (...args: A) => void, ms: number): Throttled<A> {
  let last = -Infinity;
  let pending: A | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const run = () => {
    timer = null;
    if (!pending) return;
    const args = pending;
    pending = null;
    last = Date.now();
    fn(...args);
  };

  const throttled = ((...args: A) => {
    pending = args;
    const wait = last + ms - Date.now();
    if (wait <= 0 && !timer) {
      run();
    } else if (!timer) {
      timer = setTimeout(run, Math.max(wait, 0));
    }
  }) as Throttled<A>;

  throttled.flush = () => {
    if (timer) clearTimeout(timer);
    run();
  };
  throttled.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = null;
  };
  return throttled;
}
