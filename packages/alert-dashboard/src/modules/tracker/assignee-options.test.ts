import { describe, expect, test } from "vitest";

import { dedupeAssigneeActors } from "./assignee-options.ts";

describe("dedupeAssigneeActors", () => {
  test("collapses duplicate agent sessions to one newest entry per harness and puts humans first", () => {
    const options = dedupeAssigneeActors([
      {
        key: "antigravity:old-1",
        name: "antigravity",
        kind: "agent",
        lastSeenAt: "2026-12-10T01:00:00Z",
      },
      {
        key: "antigravity:new-2",
        name: "antigravity",
        kind: "agent",
        lastSeenAt: "2026-12-16T18:00:00Z",
      },
      {
        key: "antigravity:mid-3",
        name: "antigravity",
        kind: "agent",
        lastSeenAt: "2026-12-14T12:00:00Z",
      },
      {
        key: "codex:sess-a",
        name: "codex",
        kind: "agent",
        lastSeenAt: "2026-12-15T09:00:00Z",
      },
      {
        key: "codex:sess-b",
        name: "codex",
        kind: "agent",
        lastSeenAt: "2026-12-16T09:00:00Z",
      },
      {
        key: "human:jerred",
        name: "Jerred Shepherd",
        kind: "human",
        lastSeenAt: "2026-12-12T00:00:00Z",
      },
    ]);

    expect(
      options.map((actor) => ({ key: actor.key, name: actor.name })),
    ).toEqual([
      { key: "human:jerred", name: "Jerred Shepherd" },
      { key: "antigravity:new-2", name: "antigravity" },
      { key: "codex:sess-b", name: "codex" },
    ]);
  });

  test("preserves an issue's currently assigned older agent session without adding a duplicate label", () => {
    const current = {
      key: "antigravity:old-1",
      name: "antigravity",
      kind: "agent" as const,
      lastSeenAt: "2026-12-10T01:00:00Z",
    };
    const options = dedupeAssigneeActors(
      [
        current,
        {
          key: "antigravity:new-2",
          name: "antigravity",
          kind: "agent",
          lastSeenAt: "2026-12-16T18:00:00Z",
        },
        {
          key: "human:jerred",
          name: "Jerred Shepherd",
          kind: "human",
        },
      ],
      current,
    );

    expect(options.filter((actor) => actor.name === "antigravity")).toEqual([
      current,
    ]);
  });
});
