import assert from "node:assert/strict";
import test from "node:test";
import {
  CPU_POWER_PACKAGE,
  GPU_POWER,
  energyDelaySum,
  integratePower,
  scoreStretches,
} from "./energy.ts";

test("package power uses the later sample as the average over the step", () => {
  const times = Array.from({ length: 11 }, (_, i) => i);
  const result = integratePower(times, Array(11).fill(10), true);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.energy.energyJ, 100);
  assert.equal(result.energy.durationSec, 10);
  assert.equal(result.energy.edp, 1000);
  assert.equal(result.energy.ed2p, 10000);
  assert.equal(result.energy.meanPowerW, 10);
});

test("gpu power uses the trapezoid between instantaneous samples", () => {
  const result = integratePower([0, 1, 2], [0, 10, 10], false);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.energy.energyJ, 15);
  assert.equal(result.energy.durationSec, 2);
});

test("a step longer than twice the median refuses the series", () => {
  const result = integratePower([0, 1, 2, 100], [10, 10, 10, 10], true);
  assert.deepEqual(result, { ok: false, reason: "gap" });
});

test("one sample cannot form an interval", () => {
  assert.deepEqual(integratePower([0], [10], true), { ok: false, reason: "short" });
});

test("EDS is 1 on the baseline and weighs the other stretch by k", () => {
  const steady = (watts, seconds) => ({
    label: `${watts}W`,
    color: "#000",
    xs: Array.from({ length: seconds + 1 }, (_, i) => i),
    ys: Array(seconds + 1).fill(watts),
  });
  const at2 = scoreStretches(CPU_POWER_PACKAGE, [steady(10, 10), steady(5, 10)], 2);
  assert.equal(at2[0].eds, 1);
  assert.equal(at2[1].eds, 0.75);

  const at15 = scoreStretches(GPU_POWER, [steady(10, 10), steady(5, 10)], 1.5);
  assert.ok(at15[1].energy);
  assert.equal(at15[0].eds, 1);
  assert.ok(Math.abs((at15[1].eds ?? 0) - 5 / 6) < 1e-12);
});

test("EDS stays blank when k is not above 1 or the baseline has no score", () => {
  const stretch = {
    label: "A",
    color: "#000",
    xs: [0, 1, 2],
    ys: [10, 10, 10],
  };
  const gapped = {
    label: "B",
    color: "#fff",
    xs: [0, 1, 2, 100],
    ys: [10, 10, 10, 10],
  };
  assert.equal(scoreStretches(CPU_POWER_PACKAGE, [stretch, stretch], 1)[1].eds, null);
  assert.equal(scoreStretches(CPU_POWER_PACKAGE, [gapped, stretch], 2)[1].eds, null);
  assert.equal(energyDelaySum(2, stretchEnergy(10, 10), stretchEnergy(0, 10)), null);
});

function stretchEnergy(energyJ, durationSec) {
  return {
    samples: 2,
    durationSec,
    energyJ,
    meanPowerW: durationSec === 0 ? 0 : energyJ / durationSec,
    edp: energyJ * durationSec,
    ed2p: energyJ * durationSec * durationSec,
  };
}
