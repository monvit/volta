import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_ALIAS_LENGTH,
  agentShortId,
  defaultHistoryRangeForAgent,
  disambiguatedAgentLabels,
  historyAnchorMs,
  validateAliasInput,
} from "./agents.ts";

test("disambiguatedAgentLabels appends short ID only for duplicates", () => {
  const labels = disambiguatedAgentLabels([
    { id: "11111111-aaaa", hostname: "node", alias: "Shared" },
    { id: "22222222-bbbb", hostname: "node", alias: "Shared" },
    { id: "33333333-cccc", hostname: "unique-host", alias: "" },
  ]);
  assert.equal(labels.get("11111111-aaaa"), "Shared (11111111)");
  assert.equal(labels.get("22222222-bbbb"), "Shared (22222222)");
  assert.equal(labels.get("33333333-cccc"), "unique-host");
  assert.equal(agentShortId("11111111-aaaa"), "11111111");
});

test("validateAliasInput trims printable ASCII and rejects anything else", () => {
  assert.deepEqual(validateAliasInput("  "), { valid: true, value: "" });
  assert.deepEqual(validateAliasInput("  lab-1  "), { valid: true, value: "lab-1" });
  assert.equal(validateAliasInput("a".repeat(MAX_ALIAS_LENGTH)).valid, true);
  assert.equal(validateAliasInput("a".repeat(MAX_ALIAS_LENGTH + 1)).valid, false);
  assert.equal(validateAliasInput("węzeł-1").valid, false);
  assert.equal(validateAliasInput("\u00a0lab-1\u00a0").valid, false);
  assert.equal(validateAliasInput("bad\nname").valid, false);
  assert.equal(validateAliasInput("bad\x7fname").valid, false);
});

test("defaultHistoryRangeForAgent anchors offline agents near lastSeen", () => {
  const now = Date.UTC(2026, 2, 10, 12, 0, 0);
  const lastSeenSec = Math.floor(Date.UTC(2026, 2, 5, 10, 0, 0) / 1000);
  assert.equal(historyAnchorMs(true, lastSeenSec * 1000, now), lastSeenSec * 1000 + 60_000);
  assert.equal(historyAnchorMs(false, lastSeenSec * 1000, now), now);
  const offline = { status: 2, lastSeen: { seconds: BigInt(lastSeenSec), nanos: 0 } };
  const range = defaultHistoryRangeForAgent(offline, 3600_000, now);
  assert.equal(range.to, lastSeenSec * 1000 + 60_000);
  assert.equal(range.from, range.to - 3600_000);

  const online = { status: 1, lastSeen: { seconds: BigInt(lastSeenSec), nanos: 0 } };
  const liveRange = defaultHistoryRangeForAgent(online, 3600_000, now);
  assert.equal(liveRange.to, now);
  assert.equal(liveRange.from, now - 3600_000);
});
