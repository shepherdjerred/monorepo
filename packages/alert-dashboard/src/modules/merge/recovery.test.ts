import { expect, test } from "vitest";
import { authorizesMainRepair } from "./recovery.ts";

const now = "2026-11-01T10:00:00Z";
const actor = {
  id: "operator",
  key: "operator:test",
  kind: "human" as const,
  name: "Test",
  metadata: null,
  lastSeenAt: now,
};
const evidence = {
  id: "link",
  seq: 2,
  type: "link-added" as const,
  actor,
  body: null,
  data: { kind: "pr", ref: "111" },
  createdAt: now,
};
const current: Parameters<typeof authorizesMainRepair>[0] = {
  kind: "incident",
  systems: ["main-ci"],
  status: "identified",
  command: {
    state: "owned",
    commander: actor,
    dispatcher: null,
    leaseExpiresAt: null,
    takeoverEligibleAt: now,
  },
  links: [{ kind: "pr", ref: "111", id: "link", createdAt: now }],
  timeline: [{ ...evidence, seq: 1, type: "claimed" }, evidence],
};

test("a current commander must link the exact repair PR to an active main incident", () => {
  expect(authorizesMainRepair(current, 111)).toBe(true);
  expect(authorizesMainRepair(current, 112)).toBe(false);
  expect(authorizesMainRepair({ ...current, kind: "maintenance" }, 111)).toBe(
    false,
  );
  expect(authorizesMainRepair({ ...current, status: "resolved" }, 111)).toBe(
    false,
  );
  expect(authorizesMainRepair({ ...current, systems: ["delivery"] }, 111)).toBe(
    false,
  );
  expect(authorizesMainRepair({ ...current, links: [] }, 111)).toBe(false);
  expect(
    authorizesMainRepair(
      { ...current, timeline: [{ ...evidence, actor: null }] },
      111,
    ),
  ).toBe(false);
  expect(
    authorizesMainRepair(
      {
        ...current,
        timeline: [evidence, { ...evidence, seq: 3, type: "handed-off" }],
      },
      111,
    ),
  ).toBe(false);
});
