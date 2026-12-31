import { describe, expect, test } from "vitest";
import {
  auditPhrase,
  dayLabel,
  isAuditKind,
  type AuditNames,
} from "./audit-phrase.ts";

const NAMES: AuditNames = {
  targetChannelId: "1",
  channel: (id) => (id === "1" ? "#match-reports" : undefined),
  person: (id) => (id === "7" ? "Oakheart" : undefined),
};

describe("history sentences", () => {
  test("name the player, and the channel when it is known", () => {
    expect(auditPhrase("SUBSCRIPTION_ADD", { alias: "Sable" })).toBe(
      "added Sable",
    );
    expect(auditPhrase("SUBSCRIPTION_ADD", { alias: "Sable" }, NAMES)).toBe(
      "added Sable to #match-reports",
    );
    expect(
      auditPhrase(
        "SUBSCRIPTION_MOVE",
        { alias: "Sable", toChannelId: "9" },
        NAMES,
      ),
    ).toBe("moved posts for Sable");
    expect(
      auditPhrase("PLAYER_RENAME", { previousAlias: "A", newAlias: "B" }),
    ).toBe("renamed A to B");
    expect(
      auditPhrase("SUBSCRIPTION_SET_MUTED", { alias: "Bo", isMuted: false }),
    ).toBe("unmuted Bo");
  });

  test("say who was given or lost access", () => {
    expect(
      auditPhrase(
        "ROLE_GRANT",
        { targetUserId: "7", permissions: ["reports:create"] },
        NAMES,
      ),
    ).toBe("let Oakheart manage reports");
    expect(auditPhrase("ROLE_REVOKE", { targetUserId: "8" }, NAMES)).toBe(
      "removed someone’s access",
    );
    expect(auditPhrase("ROLE_REVOKE", {})).toBe("removed access");
  });

  test("filters by what changed", () => {
    expect(isAuditKind("SUBSCRIPTION_ADD", "channels")).toBe(true);
    expect(isAuditKind("SUBSCRIPTION_ADD", "players")).toBe(true);
    expect(isAuditKind("ROLE_GRANT", "players")).toBe(false);
  });

  test("groups by the reader's own days", () => {
    const now = new Date(2026, 11, 31, 12).getTime();
    expect(dayLabel(new Date(2026, 11, 30, 23).getTime(), now)).toBe(
      "Yesterday",
    );
    expect(dayLabel(new Date(2026, 11, 28, 9).getTime(), now)).toBe("Monday");
    expect(dayLabel(new Date(2025, 0, 2).getTime(), now)).toBe(
      "January 2, 2025",
    );
  });
});
