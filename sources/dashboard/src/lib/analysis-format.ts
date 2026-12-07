import { formatNumber } from "./format.ts";

export function parseAnalysisSeriesKey(key: string) {
  const idx = key.indexOf("@");
  if (idx === -1) return { metricType: key, deviceId: "system" };
  return { metricType: key.slice(0, idx), deviceId: key.slice(idx + 1) || "system" };
}

export function formatAnalysisDeviceId(deviceId: string): string | undefined {
  if (!deviceId || deviceId === "system") return undefined;

  const cpuSlash = /^cpu=s(\d+)\/(\d+)$/.exec(deviceId);
  if (cpuSlash) return `CPU ${cpuSlash[1]}:${cpuSlash[2]}`;

  const cpuDash = /^cpu:s(\d+)-c(\d+)$/.exec(deviceId);
  if (cpuDash) return `CPU ${cpuDash[1]}:${cpuDash[2]}`;

  const cpuSocket = /^cpu:s(\d+)$/.exec(deviceId);
  if (cpuSocket) return `CPU ${cpuSocket[1]}`;

  const gpuEq = /^gpu=(.+)$/.exec(deviceId);
  if (gpuEq) return `GPU ${gpuEq[1]}`;

  const gpuColon = /^gpu:(.+)$/.exec(deviceId);
  if (gpuColon) return `GPU ${gpuColon[1]}`;

  const net = /^net(?:_ifindex=|:ifindex)(\d+)$/.exec(deviceId);
  if (net) return `if${net[1]}`;

  const disk = /^disk[=:](\d+:\d+)$/.exec(deviceId);
  if (disk) return `Disk ${disk[1]}`;

  return deviceId;
}

function formatScaledEnergyUnit(value: number, units: readonly string[]): string {
  if (!Number.isFinite(value)) return "—";
  let v = value;
  let i = 0;
  while (Math.abs(v) >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  const abs = Math.abs(v);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return `${formatNumber(v, digits)} ${units[i]}`;
}

export function formatEnergyJoules(joules: number): string {
  return formatScaledEnergyUnit(joules, ["J", "kJ", "MJ", "GJ"]);
}

export function formatEdp(edp: number): string {
  return formatScaledEnergyUnit(edp, ["J·s", "kJ·s", "MJ·s", "GJ·s", "TJ·s"]);
}

export function formatEd2p(ed2p: number): string {
  return formatScaledEnergyUnit(ed2p, ["J·s²", "kJ·s²", "MJ·s²", "GJ·s²", "TJ·s²"]);
}

export function formatEdsParam(value: number, unit: string): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const formatted =
    abs !== 0 && (abs < 0.01 || abs >= 10_000) ? value.toExponential(2) : formatNumber(value, 4);
  return `${formatted} ${unit}`;
}

export function buildEnergyBaselines(
  scores: readonly {
    metric_type: string;
    device_id: string;
    energy_j: number;
    duration_sec: number;
  }[],
): Record<string, { energy_j: number; duration_sec: number }> {
  const baselines: Record<string, { energy_j: number; duration_sec: number }> = {};
  for (const score of scores) {
    if (score.energy_j > 0 && score.duration_sec > 0) {
      baselines[`${score.metric_type}@${score.device_id}`] = {
        energy_j: score.energy_j,
        duration_sec: score.duration_sec,
      };
    }
  }
  return baselines;
}

export function describeCorrelation(r: number): {
  label: string;
  variant: "default" | "secondary" | "outline";
} {
  const abs = Math.abs(r);
  const direction = r >= 0 ? "positive" : "negative";
  if (abs >= 0.7) return { label: `Strong ${direction}`, variant: "default" };
  if (abs >= 0.4) return { label: `Moderate ${direction}`, variant: "secondary" };
  if (abs >= 0.2) return { label: `Weak ${direction}`, variant: "outline" };
  return { label: "Negligible", variant: "outline" };
}
