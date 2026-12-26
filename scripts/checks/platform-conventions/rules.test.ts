import { expect, test } from "vitest";
import { evaluateAllowlist, type AllowlistEntry } from "./rules.ts";

const sampleAllowlist: readonly AllowlistEntry[] = [
  {
    id: "existing-item",
    reason: "Documented temporary migration debt",
    owner: "ws3",
    removalCondition: "Remove after migration PR lands",
  },
];

test("passes when observed matches allowlist exactly", () => {
  const result = evaluateAllowlist(["existing-item"], sampleAllowlist);
  expect(result.unexpected).toEqual([]);
  expect(result.stale).toEqual([]);
  expect(result.invalidEntries).toEqual([]);
  expect(result.allowlisted).toHaveLength(1);
});

test("fails on unexpected new violations", () => {
  const result = evaluateAllowlist(
    ["existing-item", "new-violation"],
    sampleAllowlist,
  );
  expect(result.unexpected).toEqual(["new-violation"]);
  expect(result.stale).toEqual([]);
});

test("fails on stale allowlist entries once fixed", () => {
  const result = evaluateAllowlist([], sampleAllowlist);
  expect(result.unexpected).toEqual([]);
  expect(result.stale.map((entry) => entry.id)).toEqual(["existing-item"]);
});

test("rejects entries missing reason, owner, or removalCondition", () => {
  const result = evaluateAllowlist(
    ["bad"],
    [{ id: "bad", reason: "", owner: "ws3", removalCondition: "soon" }],
  );
  expect(result.invalidEntries).toHaveLength(1);
});

test("rejects duplicate allowlist ids", () => {
  const result = evaluateAllowlist(
    ["dup"],
    [
      {
        id: "dup",
        reason: "first",
        owner: "ws3",
        removalCondition: "later",
      },
      {
        id: "dup",
        reason: "second",
        owner: "ws3",
        removalCondition: "later",
      },
    ],
  );
  expect(result.invalidEntries).toEqual(['Duplicate allowlist entry "dup"']);
});
