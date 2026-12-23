import { expect, test } from "vitest";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import {
  defaultBatch,
  group,
  matches,
  ownerChipSeverity,
  phaseStatus,
} from "./queue-model.ts";

const batch: MergeStatus = {
  id: "MB-123",
  members: [{ pr: 4815, headSha: "a".repeat(40) }],
  state: "queued",
  mode: "single",
  reason: null,
  prepared: null,
  attempt: 1,
  revision: 1,
  githubRequestId: null,
  commits: [],
  terminal: false,
  needsAction: false,
  queuePosition: 1,
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:00:00Z",
};

test("the active landing is initially selected, even when blocked work is listed first", () => {
  const active = { ...batch, id: "MB-124", state: "reconciling" as const };
  expect(defaultBatch([batch, active])).toBe("MB-124");
  expect(defaultBatch([batch])).toBe(batch.id);
  expect(defaultBatch([])).toBeNull();
});

test("metadata contributes to search without advancing the frozen batch", () => {
  const pulls = new Map([
    [
      4815,
      { title: "Verify the stack", branch: "merge-ci", authorLogin: "agent" },
    ],
  ]);
  expect(matches(batch, pulls, "#4815 AGENT merge-ci verify")).toBe(true);
  expect(matches(batch, new Map(), "MB-123 4815")).toBe(true);
  expect(matches(batch, new Map(), "merge-ci")).toBe(false);
  expect(phaseStatus(batch, "checks")).toBe("pending");
  expect(
    phaseStatus(
      { ...batch, reason: "Waiting for CI", affectedPr: 4815 },
      "checks",
    ),
  ).toBe("active");
  const blocked = {
    ...batch,
    prepared: {
      baseSha: "a".repeat(40),
      treeSha: "b".repeat(40),
      stackNumber: null,
    },
    state: "needs-action" as const,
  };
  expect(phaseStatus(blocked, "checks")).toBe("attention");
  expect(phaseStatus({ ...batch, state: "unknown" }, "merge")).toBe(
    "attention",
  );
});

test("confirmed landings remain in progress until the exact main proof is available", () => {
  const landed = { ...batch, state: "landed" as const, terminal: true };
  expect(group(landed)).toBe("waiting");
  expect(phaseStatus(landed, "merge")).toBe("done");
  expect(phaseStatus(landed, "main")).toBe("active");
  const merged = { ...landed, state: "merged" as const };
  expect(group(merged)).toBe("attention");
  expect(phaseStatus(merged, "main")).toBe("attention");
  const proof = {
    id: 3,
    url: "https://ci.example.com",
    urls: [],
    duplicateCount: 0,
    reason: "Main publication",
  };
  for (const status of ["missing", "ambiguous", "failed"] as const) {
    expect(
      phaseStatus({ ...merged, mainPipeline: { ...proof, status } }, "main"),
    ).toBe("attention");
    expect(group({ ...merged, mainPipeline: { ...proof, status } })).toBe(
      "attention",
    );
  }
  const superseded = {
    ...merged,
    mainPipeline: { ...proof, status: "superseded" as const },
  };
  expect(group(superseded)).toBe("finished");
  expect(phaseStatus(superseded, "main")).toBe("done");
  const success = {
    ...merged,
    mainPipeline: { ...proof, status: "success" as const },
  };
  expect(group(success)).toBe("finished");
  expect(phaseStatus(success, "main")).toBe("done");
  for (const phase of ["checks", "merge", "main"] as const)
    expect(phaseStatus({ ...batch, state: "cancelled" }, phase)).toBe(
      "cancelled",
    );
});

test("owner chip severity and search reflect active, blocked, and autopilot ownership", () => {
  expect(ownerChipSeverity("active", false)).toBe("info");
  expect(ownerChipSeverity("active", true)).toBe("info");
  expect(ownerChipSeverity("blocked", false)).toBe("warning");
  expect(ownerChipSeverity("blocked", true)).toBe("warning");
  expect(ownerChipSeverity("unowned", false)).toBe("warning");
  expect(ownerChipSeverity("unowned", true)).toBe("error");

  const activeOwner = {
    kind: "active" as const,
    label: "macbook / monorepo",
    agentKey: "claude-code:sess-01",
  };
  const unowned = {
    kind: "unowned" as const,
    label: "Unowned (autopilot)",
  };
  expect(matches(batch, new Map(), "macbook monorepo", activeOwner)).toBe(true);
  expect(matches(batch, new Map(), "sess-01", activeOwner)).toBe(true);
  expect(matches(batch, new Map(), "autopilot", unowned)).toBe(true);
  expect(matches(batch, new Map(), "autopilot", activeOwner)).toBe(false);
});
