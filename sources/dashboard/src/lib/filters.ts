function isFiniteValue(v: number): boolean {
  return Number.isFinite(v);
}

/** Trailing simple moving average with progressive warmup (no abrupt window cliff). */
export function computeSma(values: number[], windowSize: number): (number | null)[] {
  if (windowSize < 1) return values.map(() => null);

  const result: (number | null)[] = [];
  const queue: number[] = [];
  let sum = 0;

  for (const v of values) {
    if (!isFiniteValue(v)) {
      result.push(null);
      continue;
    }
    queue.push(v);
    sum += v;
    if (queue.length > windowSize) sum -= queue.shift()!;
    result.push(sum / queue.length);
  }

  return result;
}

/** Exponential moving average with α = 2 / (windowSize + 1). */
export function computeEma(values: number[], windowSize: number): (number | null)[] {
  if (windowSize < 1) return values.map(() => null);

  const alpha = 2 / (windowSize + 1);
  const result: (number | null)[] = [];
  let ema: number | null = null;

  for (const v of values) {
    if (!isFiniteValue(v)) {
      result.push(ema);
      continue;
    }
    ema = ema === null ? v : alpha * v + (1 - alpha) * ema;
    result.push(ema);
  }

  return result;
}

export interface RollingBand {
  mean: (number | null)[];
  upper: (number | null)[];
  lower: (number | null)[];
}

/** Rolling mean ± 1σ envelope; lower bound clamped to ≥ 0 when all samples are non-negative. */
export function computeRollingBand(values: number[], windowSize: number): RollingBand {
  const mean: (number | null)[] = [];
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];

  if (windowSize < 1) {
    const empty = values.map((): null => null);
    return { mean: empty, upper: empty, lower: empty };
  }

  const clampLower = values.length > 0 && values.every((v) => !isFiniteValue(v) || v >= 0);

  const queue: number[] = [];
  let sum = 0;
  let sqSum = 0;

  for (const v of values) {
    if (!isFiniteValue(v)) {
      mean.push(null);
      upper.push(null);
      lower.push(null);
      continue;
    }

    queue.push(v);
    sum += v;
    sqSum += v * v;
    if (queue.length > windowSize) {
      const removed = queue.shift()!;
      sum -= removed;
      sqSum -= removed * removed;
    }

    const n = queue.length;
    const m = sum / n;
    const variance = Math.max(0, sqSum / n - m * m);
    const sigma = Math.sqrt(variance);
    let lo = m - sigma;
    const hi = m + sigma;
    if (clampLower) lo = Math.max(0, lo);

    mean.push(m);
    upper.push(hi);
    lower.push(lo);
  }

  return { mean, upper, lower };
}

export const SMOOTHING_WINDOWS = [5, 15, 30, 60] as const;
export type SmoothingWindowSize = (typeof SMOOTHING_WINDOWS)[number];

export type SmoothingFilterMode = "none" | "sma" | "ema";
