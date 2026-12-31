import {
  ApprovalKindSchema,
  type ApprovalKind,
  type ApprovalRequest,
} from "@shepherdjerred/iris-protocol/approvals";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ApprovalDetailsView } from "#src/features/approvals/approval-details-view.tsx";
import {
  ApprovalDiffView,
  parseDiffLines,
} from "#src/features/approvals/approval-diff-view.tsx";
import {
  APPROVAL_KIND_TITLES,
  formatApprovalScope,
  getApprovalMeta,
  getApprovalTitle,
  getGrantButtons,
  getRiskLabel,
  resolveApprovalRisk,
  shouldShowApprovalSummary,
} from "#src/features/approvals/approval-meta.ts";
import { selectVisibleArchivedTopics } from "#src/features/shell/sidebar-nav.tsx";

function makeRequest(
  overrides: Partial<ApprovalRequest> & { readonly kind: ApprovalKind },
): ApprovalRequest {
  return {
    id: "apr-1",
    sessionId: "topic-tsmc",
    idempotencyKey: "idem-1",
    status: "pending",
    summary: "Summary text",
    scopeKey: "mc:live",
    details: {},
    createdAt: "2026-12-29T00:00:00.000Z",
    ...overrides,
  };
}

function renderCard(
  kind: ApprovalKind,
  details: Record<string, unknown>,
  scopeKey: string,
): string {
  return renderToStaticMarkup(
    createElement(ApprovalDetailsView, {
      item: makeRequest({ kind, scopeKey, details }),
      compact: true,
    }),
  );
}

describe("approval-meta titles and risk derivation", () => {
  test("provides human-readable non-snake_case titles for every ApprovalKind", () => {
    for (const kind of ApprovalKindSchema.options) {
      const title = getApprovalTitle(kind);
      expect(title.length).toBeGreaterThan(0);
      expect(title).not.toContain("_");
      expect(APPROVAL_KIND_TITLES[kind]).toBe(title);
    }
    expect(getApprovalTitle("mc_command")).toBe("Live TSMC Command");
    expect(getApprovalTitle("discord_write")).toBe("Send Discord Message");
    expect(getApprovalTitle("send_imessage")).toBe("Send iMessage");
    expect(getApprovalTitle("send_email")).toBe("Send Email");
    expect(getApprovalTitle("obsidian_write")).toBe("Write Obsidian Note");
    expect(getApprovalTitle("tracker_write")).toBe("Tracker (SJ) Write");
    expect(getApprovalTitle("ha_call")).toBe("Home Assistant Action");
    expect(getApprovalTitle("credential_exec")).toBe("1Password Credential");
    expect(getApprovalTitle("vault_login")).toBe("Passkey Login");
  });

  test("resolves risk with precedence item.risk > details.risk > kind defaults", () => {
    expect(
      resolveApprovalRisk({
        kind: "obsidian_write",
        risk: "high",
        details: { risk: "low", mode: "create" },
      }),
    ).toBe("high");
    expect(
      resolveApprovalRisk({
        kind: "obsidian_write",
        details: { risk: "medium", mode: "create" },
      }),
    ).toBe("medium");
    expect(
      resolveApprovalRisk({
        kind: "obsidian_write",
        details: { mode: "create", existed: false },
      }),
    ).toBe("low");
    expect(
      resolveApprovalRisk({
        kind: "obsidian_write",
        details: { mode: "overwrite", existed: true },
      }),
    ).toBe("medium");
    expect(resolveApprovalRisk({ kind: "mc_command", details: {} })).toBe(
      "medium",
    );
    expect(
      resolveApprovalRisk({
        kind: "tracker_write",
        details: { destructive: true },
      }),
    ).toBe("high");
    expect(resolveApprovalRisk({ kind: "discord_write", details: {} })).toBe(
      "high",
    );
    expect(getRiskLabel("low")).toBe("Low");
    expect(getRiskLabel("medium")).toBe("Medium");
    expect(getRiskLabel("high")).toBe("High");
  });
});

describe("formatApprovalScope and summary deduplication", () => {
  test("formats scopeKey patterns into human-readable labels", () => {
    expect(formatApprovalScope("mc_command", "mc:live")).toBe(
      "Live TSMC server",
    );
    expect(formatApprovalScope("mc_command", "mc:sandbox")).toBe(
      "TSMC sandbox",
    );
    expect(formatApprovalScope("discord_write", "discord:send:123")).toBe(
      "Discord channel #123",
    );
    expect(formatApprovalScope("discord_write", "discord:write:me")).toBe(
      "Discord messages as me",
    );
    expect(formatApprovalScope("discord_write", "discord:slash:123:cmd")).toBe(
      "Discord /cmd",
    );
    expect(formatApprovalScope("ha_call", "ha:lock")).toBe(
      "Home Assistant · lock",
    );
    expect(
      formatApprovalScope("obsidian_write", "obsidian:primary:Daily"),
    ).toBe("Primary Vault · Daily");
    expect(
      formatApprovalScope("obsidian_write", "obsidian:work:Notes", {
        vaultLabel: "Work Vault",
        vault: "work",
      }),
    ).toBe("Work Vault · Notes");
    expect(
      formatApprovalScope("obsidian_write", "obsidian:primary:Inbox", {
        vault: "work-notes",
      }),
    ).toBe("Work Notes Vault · Inbox");
    expect(
      getApprovalMeta({
        kind: "obsidian_write",
        scopeKey: "obsidian:work:Projects",
        details: { vaultLabel: "Work Vault", vault: "work" },
      }).scopeLabel,
    ).toBe("Work Vault · Projects");
    expect(formatApprovalScope("send_imessage", "imessage:+15551234567")).toBe(
      "iMessage · +15551234567",
    );
    expect(formatApprovalScope("send_email", "email:team@example.com")).toBe(
      "Email · team@example.com",
    );
    expect(formatApprovalScope("tracker_write", "tracker:SJ:delete")).toBe(
      "Tracker · SJ (delete)",
    );
    expect(
      formatApprovalScope("credential_exec", "op://Homelab/GitHub:gh"),
    ).toBe("1Password · op://Homelab/GitHub · gh");
    expect(formatApprovalScope("vault_login", "login:github.com")).toBe(
      "Passkey Login · github.com",
    );
    expect(
      getApprovalMeta({ kind: "mc_command", scopeKey: "mc:live", details: {} }),
    ).toEqual({
      title: "Live TSMC Command",
      risk: "medium",
      riskLabel: "Medium",
      scopeLabel: "Live TSMC server",
    });
  });

  test("hides redundant summary for rich cards with body details and preserves it for vault/sparse items", () => {
    const richCases: readonly [ApprovalKind, Record<string, unknown>][] = [
      ["mc_command", { commandText: "toolkit mc say hi" }],
      ["obsidian_write", { relativePath: "Daily/2026-12-29.md" }],
      ["send_imessage", { to: "+15551234567", bodyPreview: "On my way" }],
      ["credential_exec", { itemRef: "op://Homelab/GH", envVar: "GH_TOKEN" }],
    ];
    for (const [kind, details] of richCases) {
      expect(shouldShowApprovalSummary(makeRequest({ kind, details }))).toBe(
        false,
      );
    }
    expect(
      shouldShowApprovalSummary(
        makeRequest({ kind: "mc_command", details: {} }),
      ),
    ).toBe(true);
    expect(
      shouldShowApprovalSummary(
        makeRequest({ kind: "vault_login", details: { domain: "github.com" } }),
      ),
    ).toBe(true);
    expect(
      shouldShowApprovalSummary(
        makeRequest({ kind: "tracker_write", details: { title: "Fix CI" } }),
      ),
    ).toBe(true);
    expect(
      shouldShowApprovalSummary(
        makeRequest({ kind: "vault_login", summary: "   " }),
      ),
    ).toBe(false);
  });
});

describe("getGrantButtons", () => {
  test("places primary Allow MC in chat on far right beside subtle Once for non-home mc_command", () => {
    const buttons = getGrantButtons(
      makeRequest({ kind: "mc_command", sessionId: "topic-tsmc" }),
      { includeAlwaysAllow: true },
    );
    expect(
      buttons.map((b) => [b.decision, b.label, b.variant, b.featured]),
    ).toEqual([
      ["approve_10m", "Allow 10m", "secondary", false],
      ["approve_once", "Once", "secondary", false],
      ["approve_chat", "Allow MC in chat", "primary", true],
    ]);

    const homeButtons = getGrantButtons(
      makeRequest({ kind: "mc_command", sessionId: "home" }),
      { includeAlwaysAllow: true },
    );
    expect(homeButtons.map((b) => [b.decision, b.variant])).toEqual([
      ["approve_10m", "secondary"],
      ["approve_once", "primary"],
    ]);
  });

  test("returns only primary Approve once for discord_write and allowTimedGrant=false", () => {
    expect(
      getGrantButtons(makeRequest({ kind: "discord_write" }), {
        includeAlwaysAllow: true,
      }).map((b) => [b.decision, b.label, b.variant]),
    ).toEqual([["approve_once", "Approve once", "primary"]]);

    expect(
      getGrantButtons(
        makeRequest({
          kind: "tracker_write",
          details: { allowTimedGrant: false, destructive: true },
        }),
        { includeAlwaysAllow: true },
      ).map((b) => b.decision),
    ).toEqual(["approve_once"]);
  });

  test("keeps secondary chat/10m actions left of primary Approve once for other kinds", () => {
    expect(
      getGrantButtons(makeRequest({ kind: "tracker_write" }), {
        includeAlwaysAllow: true,
      }).map((b) => [b.decision, b.label, b.variant]),
    ).toEqual([
      ["approve_chat", "Allow in chat", "secondary"],
      ["approve_10m", "10m", "secondary"],
      ["approve_once", "Approve once", "primary"],
    ]);

    expect(
      getGrantButtons(makeRequest({ kind: "ha_call" }), {
        includeAlwaysAllow: true,
      }).map((b) => [b.decision, b.variant]),
    ).toEqual([
      ["approve_chat", "secondary"],
      ["approve_10m", "secondary"],
      ["always_allow", "secondary"],
      ["approve_once", "primary"],
    ]);
  });
});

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
        reason: "Notify players",
      },
      "mc:live",
    );
    expect(mcHtml).toContain("iris-approval-terminal");
    expect(mcHtml).toContain("Live TSMC");
    expect(mcHtml).toContain("Notify players");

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
    expect(discordHtml).toContain("Once only");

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
