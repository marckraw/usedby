import { setTimeout as sleep } from 'node:timers/promises';

export interface LimiterOptions {
  /** Most tasks running at once. */
  concurrency: number;
  /** Most tasks started in any one window. */
  perWindow: number;
  windowMs: number;
}

export type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

/** Runs tasks in order as fast as the limits allow: a burst first, then as the window moves on. */
export const createLimiter = ({ concurrency, perWindow, windowMs }: LimiterOptions): Limiter => {
  const starts: Array<number> = [];
  const waiting: Array<() => void> = [];
  let running = 0;

  const enter = async (): Promise<void> => {
    if (running < concurrency) {
      running += 1;
    } else {
      // The task that leaves hands its place over, so `running` does not change.
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    }

    for (;;) {
      const now = performance.now();
      while (starts[0] !== undefined && starts[0] <= now - windowMs) {
        starts.shift();
      }
      const [oldest] = starts;
      if (oldest === undefined || starts.length < perWindow) {
        starts.push(now);
        return;
      }
      await sleep(oldest + windowMs - now + 1);
    }
  };

  const leave = (): void => {
    const next = waiting.shift();
    if (next === undefined) {
      running -= 1;
    } else {
      next();
    }
  };

  return async (task) => {
    await enter();
    try {
      return await task();
    } finally {
      leave();
    }
  };
};
