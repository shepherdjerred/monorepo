import type { ApprovalRequest } from "@shepherdjerred/iris-protocol/approvals";
import { describe, expect, test } from "vitest";
import { getGrantButtons } from "#src/features/approvals/approval-meta.ts";

type GrantItem = Pick<ApprovalRequest, "kind" | "sessionId" | "details">;

function labels(overrides: Partial<GrantItem>) {
  return getGrantButtons(
    {
      kind: "discord_write",
      sessionId: "topic-example",
      details: { identity: "me", allowTimedGrant: true },
      ...overrides,
    },
    { includeAlwaysAllow: true },
  ).map((button) => [button.decision, button.label]);
}

describe("Discord grant buttons", () => {
  test("offers one chat-wide grant that names the identity", () => {
    expect(labels({})).toEqual([
      ["approve_once", "Once"],
      ["approve_chat", "Allow as me in chat"],
    ]);
  });

  test("offers no grant in Home or for writes that must always ask", () => {
    const once = [["approve_once", "Approve once"]];
    expect(labels({ sessionId: "home" })).toEqual(once);
    expect(
      labels({ details: { identity: "me", allowTimedGrant: false } }),
    ).toEqual(once);
    expect(labels({ details: { identity: "me" } })).toEqual(once);
  });
});
