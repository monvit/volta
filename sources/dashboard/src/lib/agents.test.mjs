import assert from "node:assert/strict";
import test from "node:test";
import { defaultHistoryRangeForAgent, historyAnchorMs } from "./agents.ts";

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
