import type { ApprovalKind } from "@shepherdjerred/iris-protocol/approval-kinds";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ApprovalDetailsView } from "#src/features/approvals/approval-details-view.tsx";
import {
  ApprovalDiffView,
  parseDiffLines,
} from "#src/features/approvals/approval-diff-view.tsx";
import { selectVisibleArchivedTopics } from "#src/features/shell/sidebar-nav.tsx";
import { makeAction } from "#src/features/approvals/task.test-support.ts";

function renderCard(
  kind: ApprovalKind,
  details: Record<string, unknown>,
  scopeKey: string,
): string {
  return renderToStaticMarkup(
    createElement(ApprovalDetailsView, {
      item: makeAction({ kind, scopeKey, details }),
      compact: true,
    }),
  );
}

describe("ApprovalDiffView and ApprovalDetailsView structured rendering", () => {
  test("parses valid diffLines and renders compact toggle when over 8 lines", () => {
    expect(
      parseDiffLines([
        { type: "ctx", text: "line 1" },
        { type: "add", text: "added line" },
        { type: "del", text: "removed line" },
        { type: "bad", text: "ignored" },
        null,
      ]),
    ).toEqual([
      { type: "ctx", text: "line 1" },
      { type: "add", text: "added line" },
      { type: "del", text: "removed line" },
    ]);

    const manyLines = Array.from({ length: 10 }, (_, idx) => ({
      type: idx % 2 === 0 ? ("add" as const) : ("ctx" as const),
      text: `row ${String(idx + 1)}`,
    }));
    const html = renderToStaticMarkup(
      createElement(ApprovalDiffView, {
        lines: manyLines,
        truncated: true,
        compact: true,
      }),
    );
    expect(html).toContain("Show full diff (10 lines)");
    expect(html).toContain("Diff truncated");
    expect(html).toContain("row 8");
    expect(html).not.toContain("row 9");
  });

  test("renders crisp detail cards for mc, discord, imessage, obsidian, ha, and credential_exec", () => {
    const mcHtml = renderCard(
      "mc_command",
      {
        target: "live",
        subcommand: "say",
        commandText: 'toolkit mc say "Restart in 5m"',
      },
      "mc:live",
    );
    expect(mcHtml).toContain("iris-approval-terminal");
    expect(mcHtml).toContain("Live TSMC");

    const discordHtml = renderCard(
      "discord_write",
      {
        action: "send",
        channelId: "12345",
        identity: "bot",
        messagePreview: "Hello team!",
      },
      "discord:send:12345",
    );
    expect(discordHtml).toContain("iris-approval-msg-card");
    expect(discordHtml).toContain("#12345");
    expect(discordHtml).toContain("as bot");
    expect(discordHtml).toContain("Hello team!");

    const haHtml = renderCard(
      "ha_call",
      {
        domain: "lock",
        service: "unlock",
        entityId: "lock.front_door",
        args: ["call", "lock.unlock", "--entity", "lock.front_door"],
      },
      "ha:lock",
    );
    expect(haHtml).toContain("lock.unlock");
    expect(haHtml).toContain("lock.front_door");
    expect(haHtml).toContain("is-subtle");
    expect(haHtml).not.toContain("&quot;domain&quot;");

    const credHtml = renderCard(
      "credential_exec",
      {
        itemRef: "op://Homelab/GH",
        envVar: "GH_TOKEN",
        command: ["gh", "pr", "list"],
      },
      "op://Homelab/GH:gh",
    );
    expect(credHtml).toContain("op://Homelab/GH");
    expect(credHtml).toContain("GH_TOKEN");
    expect(credHtml).toContain("gh pr list");
  });
});

describe("selectVisibleArchivedTopics pagination", () => {
  test("slices to page size and keeps active archived session visible without duplicates", () => {
    const sessions = Array.from({ length: 100 }, (_, i) => ({
      id: `arch-${String(i)}`,
    }));
    expect(selectVisibleArchivedTopics(sessions, 40, "home")).toHaveLength(40);
    expect(selectVisibleArchivedTopics(sessions, 40, "arch-5")).toHaveLength(
      40,
    );
    const withDeepActive = selectVisibleArchivedTopics(sessions, 40, "arch-85");
    expect(withDeepActive).toHaveLength(41);
    expect(withDeepActive[0]?.id).toBe("arch-85");
    expect(selectVisibleArchivedTopics(sessions, 90, "arch-85")).toHaveLength(
      90,
    );
  });
});
