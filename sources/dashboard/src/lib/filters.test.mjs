import assert from "node:assert/strict";
import test from "node:test";
import { computeEma, computeRollingBand, computeSma } from "./filters.ts";

test("SMA warms up on a short prefix and then uses a full trailing window", () => {
  assert.deepEqual(computeSma([1, 2, 3, 4], 3), [1, 1.5, 2, 3]);
});

test("SMA skips non-finite samples without pulling them into the window", () => {
  assert.deepEqual(computeSma([1, Number.NaN, 3], 2), [1, null, 2]);
});

test("EMA starts at the first sample and uses α = 2 / (period + 1)", () => {
  assert.deepEqual(computeEma([1, 2, 3, 4], 3), [1, 1.5, 2.25, 3.125]);
});

test("EMA holds the last average across a non-finite sample", () => {
  assert.deepEqual(computeEma([10, Number.NaN, 0], 3), [10, 10, 5]);
});

test("rolling band is the window mean ± population σ, clamped at zero for non-negative series", () => {
  const band = computeRollingBand([0, 2], 2);
  assert.deepEqual(band.mean, [0, 1]);
  assert.deepEqual(band.upper, [0, 2]);
  assert.deepEqual(band.lower, [0, 0]);
});

test("rolling band can go negative when the series does", () => {
  const band = computeRollingBand([-2, 2], 2);
  assert.deepEqual(band.mean[1], 0);
  assert.equal(band.lower[1], -2);
  assert.equal(band.upper[1], 2);
});
