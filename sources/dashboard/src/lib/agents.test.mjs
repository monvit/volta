import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_ALIAS_LENGTH,
  agentShortId,
  disambiguatedAgentLabels,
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
