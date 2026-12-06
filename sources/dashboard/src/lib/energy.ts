/**
 * Energy and delay for one power series.
 *
 * Package and core samples are the average watts since the previous sample
 * (RAPL), so each step is that later reading times its length. GPU and memory
 * samples are instantaneous, so the step is a trapezoid. A step longer than
 * twice the median step refuses the series: the stored watts do not describe
 * the hole.
 *
 * Metric numbers match `sources/proto/types/metric.proto`.
 */

export const CPU_POWER_PACKAGE = 100;
export const CPU_POWER_CORES = 101;
export const GPU_POWER = 200;
export const RAM_POWER = 300;

const INTERVAL_AVERAGE = new Set([CPU_POWER_PACKAGE, CPU_POWER_CORES]);

export function isPowerMetric(metric: number) {
  return INTERVAL_AVERAGE.has(metric) || metric === GPU_POWER || metric === RAM_POWER;
}

export interface StretchEnergy {
  samples: number;
  durationSec: number;
  energyJ: number;
  meanPowerW: number;
  edp: number;
  ed2p: number;
}

export type IntegrateFailure = "gap" | "short";

export function integratePower(
  timesSec: readonly number[],
  values: readonly number[],
  intervalAverage: boolean,
): { ok: true; energy: StretchEnergy } | { ok: false; reason: IntegrateFailure } {
  const finite: { t: number; value: number }[] = [];
  const n = Math.min(timesSec.length, values.length);
  for (let i = 0; i < n; i++) {
    const t = timesSec[i];
    const value = values[i];
    if (Number.isFinite(t) && Number.isFinite(value)) finite.push({ t, value });
  }
  finite.sort((a, b) => a.t - b.t);

  const steps: { left: number; right: number; dt: number }[] = [];
  for (let i = 1; i < finite.length; i++) {
    const dt = finite[i].t - finite[i - 1].t;
    if (dt > 0) steps.push({ left: finite[i - 1].value, right: finite[i].value, dt });
  }
  if (steps.length === 0) return { ok: false, reason: "short" };

  const ordered = steps.map((step) => step.dt).sort((a, b) => a - b);
  const median = ordered[Math.floor(ordered.length / 2)];
  if (steps.some((step) => step.dt > 2 * median)) return { ok: false, reason: "gap" };

  let energyJ = 0;
  let durationSec = 0;
  for (const step of steps) {
    energyJ += intervalAverage ? step.right * step.dt : 0.5 * (step.left + step.right) * step.dt;
    durationSec += step.dt;
  }

  return {
    ok: true,
    energy: {
      samples: finite.length,
      durationSec,
      energyJ,
      meanPowerW: energyJ / durationSec,
      edp: energyJ * durationSec,
      ed2p: energyJ * durationSec * durationSec,
    },
  };
}

/** EDS against a baseline stretch. The baseline itself scores 1. `k` must be > 1. */
export function energyDelaySum(k: number, current: StretchEnergy, baseline: StretchEnergy) {
  if (!(k > 1) || baseline.energyJ <= 0 || baseline.durationSec <= 0) return null;
  return (
    ((k - 1) / k) * (current.energyJ / baseline.energyJ) +
    (1 / k) * (current.durationSec / baseline.durationSec)
  );
}

export interface ScoredStretch {
  label: string;
  color: string;
  energy: StretchEnergy | null;
  reason: IntegrateFailure | null;
  eds: number | null;
}

export function scoreStretches(
  metric: number,
  series: readonly { label: string; color: string; xs: number[]; ys: number[] }[],
  k: number,
): ScoredStretch[] {
  const intervalAverage = INTERVAL_AVERAGE.has(metric);
  const integrated = series.map((item) => {
    const result = integratePower(item.xs, item.ys, intervalAverage);
    return {
      label: item.label,
      color: item.color,
      energy: result.ok ? result.energy : null,
      reason: result.ok ? null : result.reason,
    };
  });
  const baseline = integrated[0]?.energy ?? null;
  const ranked = baseline != null && Number.isFinite(k) && k > 1;
  return integrated.map((row, index) => ({
    ...row,
    eds:
      !ranked || row.energy == null
        ? null
        : index === 0
          ? 1
          : energyDelaySum(k, row.energy, baseline),
  }));
}
