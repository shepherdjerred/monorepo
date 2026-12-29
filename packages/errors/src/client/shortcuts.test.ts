import {
  matchesCommand,
  toast,
  type ShortcutEvent,
} from "@shepherdjerred/console-ui";
import { describe, expect, test } from "vitest";
import type { IssueListItem } from "#shared/contract.ts";
import type { EventDetail, EventListItem } from "#shared/event-contract.ts";
import { issueTriage } from "./format.ts";
import { buildLoadedIssuesSection } from "./palette-model.ts";
import { errorsShortcuts } from "./shortcuts.ts";

function keyEvent(
  key: string,
  modifiers: { readonly metaKey?: boolean; readonly ctrlKey?: boolean } = {},
): ShortcutEvent & { readonly prevented: () => boolean } {
  let prevented = false;
  return {
    key,
    code: /^[a-z]$/iu.test(key) ? `Key${key.toUpperCase()}` : key,
    metaKey: modifiers.metaKey ?? false,
    ctrlKey: modifiers.ctrlKey ?? false,
    altKey: false,
    shiftKey: false,
    target: null,
    defaultPrevented: false,
    preventDefault: () => {
      prevented = true;
    },
    prevented: () => prevented,
  };
}

const SAMPLE_ISSUE: IssueListItem = {
  id: "11111111-1111-4111-8111-111111111111",
  identifier: "ERR-42",
  projectId: 1,
  projectSlug: "scout-web",
  projectName: "Scout Web",
  primaryFingerprint: "fp-match-loader-null",
  type: "TypeError",
  value: "Cannot read properties of null (reading 'puuid')",
  transaction: "GET /api/matches/:id",
  level: "error",
  state: "OPEN",
  resolvedInRelease: null,
  regressedCount: 2,
  digestedEventCount: 18,
  storedEventCount: 2,
  firstSeen: "2026-11-24T12:00:00Z",
  lastSeen: "2026-11-25T02:25:00Z",
  lastRelease: "scout@2026.11.24",
  trackerIssueIdentifier: "AI-412",
  revision: 3,
};

const SECOND_ISSUE: IssueListItem = {
  ...SAMPLE_ISSUE,
  id: "22222222-2222-4222-8222-222222222222",
  identifier: undefined,
  projectSlug: "golink",
  projectName: "Go links",
  type: "ReferenceError",
  value: "slug is not defined",
};

const EVENT_NEWEST: EventDetail = {
  id: "33333333-3333-4333-8333-333333333333",
  eventId: "aaaabbbbccccdddd",
  issueId: SAMPLE_ISSUE.id,
  projectId: 1,
  timestamp: "2026-11-25T02:25:00Z",
  ingestedAt: "2026-11-25T02:25:01Z",
  release: "scout@2026.11.24",
  environment: "production",
  platform: "javascript",
  level: "error",
  transaction: "GET /api/matches/:id",
  stacktraceMd: "",
  requestLine: null,
  operation: null,
  links: [],
  exceptions: [],
  breadcrumbs: [],
  tags: {},
  contexts: {},
  request: null,
  sdk: null,
  rawData: {},
};

const EVENT_MIDDLE: EventListItem = {
  ...EVENT_NEWEST,
  id: "44444444-4444-4444-8444-444444444444",
  eventId: "1111222233334444",
};

const EVENT_OLDEST: EventListItem = {
  ...EVENT_NEWEST,
  id: "55555555-5555-4555-8555-555555555555",
  eventId: "9999888877776666",
};

describe("Errors keyboard shortcut registry", () => {
  test("dispatches global, issues, and issue-detail shortcuts strictly by active scope", () => {
    const registry = errorsShortcuts.createRegistry({
      target: null,
      isBlocked: () => false,
      ownsKeys: () => false,
      apple: true,
    });
    const events: string[] = [];

    const unregGlobal = registry.register(
      errorsShortcuts.globalEntries(() => ({
        onOpenShortcuts: () => {
          events.push("sheet");
        },
        onUndo: () => {
          events.push("undo");
          return true;
        },
      })),
    );
    const unregIssues = registry.register(
      errorsShortcuts.issuesEntries(() => ({
        onStep: (delta) => {
          events.push(delta > 0 ? "next" : "prev");
          return true;
        },
        onOpen: () => {
          events.push("open");
          return true;
        },
        onToggleSelect: () => {
          events.push("select");
          return true;
        },
        onResolve: () => {
          events.push("issues:resolve");
          return true;
        },
        onMute: () => {
          events.push("issues:mute");
          return true;
        },
        onClearSelection: () => {
          events.push("clear");
          return true;
        },
      })),
    );
    const unregDetail = registry.register(
      errorsShortcuts.detailEntries(() => ({
        onNewerEvent: () => {
          events.push("event:newer");
          return true;
        },
        onOlderEvent: () => {
          events.push("event:older");
          return true;
        },
        onResolve: () => {
          events.push("detail:resolve");
          return true;
        },
        onMute: () => {
          events.push("detail:mute");
          return true;
        },
      })),
    );

    expect(registry.handleKeyDown(keyEvent("?"))).toBe(true);
    expect(registry.handleKeyDown(keyEvent("z", { metaKey: true }))).toBe(true);
    expect(registry.handleKeyDown(keyEvent("j"))).toBe(false);
    expect(registry.handleKeyDown(keyEvent("["))).toBe(false);
    expect(registry.sheet().map((group) => group.group)).toEqual(["General"]);

    const releaseIssues = registry.activateScope(errorsShortcuts.ISSUES_SCOPE);
    expect(registry.sheet().map((group) => group.group)).toEqual([
      "General",
      "Issues",
    ]);
    for (const key of ["j", "k", "x", "e", "m", "Enter", "Escape"]) {
      const ev = keyEvent(key);
      expect(registry.handleKeyDown(ev)).toBe(true);
      expect(ev.prevented()).toBe(true);
    }
    expect(registry.handleKeyDown(keyEvent("["))).toBe(false);
    releaseIssues();

    const releaseDetail = registry.activateScope(errorsShortcuts.DETAIL_SCOPE);
    expect(registry.sheet().map((group) => group.group)).toEqual([
      "General",
      "Issue detail",
    ]);
    for (const key of ["[", "]", "e", "m"]) {
      const ev = keyEvent(key);
      expect(registry.handleKeyDown(ev)).toBe(true);
      expect(ev.prevented()).toBe(true);
    }
    expect(registry.handleKeyDown(keyEvent("j"))).toBe(false);
    releaseDetail();

    expect(events).toEqual([
      "sheet",
      "undo",
      "next",
      "prev",
      "select",
      "issues:resolve",
      "issues:mute",
      "open",
      "clear",
      "event:newer",
      "event:older",
      "detail:resolve",
      "detail:mute",
    ]);

    unregDetail();
    unregIssues();
    unregGlobal();
    registry.destroy();
  });
});

describe("Triage helpers, CLI command, and event stepping", () => {
  test("formats issue refs, CLI commands, toast titles, and tab matching", () => {
    expect(issueTriage.ref(SAMPLE_ISSUE)).toBe("ERR-42");
    expect(issueTriage.ref(SECOND_ISSUE)).toBe(SECOND_ISSUE.id);
    expect(issueTriage.cliCommand(SAMPLE_ISSUE)).toBe(
      "toolkit errors show ERR-42",
    );
    expect(issueTriage.toastTitle("RESOLVED", [SAMPLE_ISSUE])).toBe(
      "Resolved ERR-42",
    );
    expect(issueTriage.toastTitle("MUTED", [SAMPLE_ISSUE, SECOND_ISSUE])).toBe(
      "Muted 2 issues",
    );
    expect(issueTriage.matchesTab("RESOLVED", 0, "unresolved")).toBe(false);
    expect(issueTriage.matchesTab("RESOLVED", 0, "resolved")).toBe(true);
    expect(issueTriage.matchesTab("MUTED", 2, "muted")).toBe(true);
    expect(issueTriage.matchesTab("OPEN", 2, "regressed")).toBe(true);
  });

  test("computes adjacent event hrefs for [ and ] stepping", () => {
    const events = [EVENT_NEWEST, EVENT_MIDDLE, EVENT_OLDEST];
    const atNewest = issueTriage.adjacentEvents("ERR-42", EVENT_NEWEST, events);
    expect(atNewest.newerHref).toBeNull();
    expect(atNewest.olderHref).toBe(`/issues/ERR-42/events/${EVENT_MIDDLE.id}`);

    const atMiddle = issueTriage.adjacentEvents(
      "ERR-42",
      { ...EVENT_NEWEST, id: EVENT_MIDDLE.id },
      events,
    );
    expect(atMiddle.newerHref).toBe("/issues/ERR-42");
    expect(atMiddle.olderHref).toBe(`/issues/ERR-42/events/${EVENT_OLDEST.id}`);
  });

  test("toast.undoLatest runs the latest undo callback once", () => {
    let calls = 0;
    const id = toast.undo("Resolved ERR-42", {
      undo: () => {
        calls += 1;
      },
    });
    expect(toast.undoLatest()).toBe(true);
    expect(calls).toBe(1);
    expect(toast.undoLatest()).toBe(false);
    toast.dismiss(id);
  });
});

describe("Local ⌘K palette loaded issues search", () => {
  test("matches loaded issues by ERR-N identifier, title, and project", () => {
    const sections = buildLoadedIssuesSection([SAMPLE_ISSUE, SECOND_ISSUE]);
    const [first, second] = sections[0]?.items ?? [];
    if (first === undefined || second === undefined) {
      throw new Error("Expected two loaded issue commands");
    }
    expect(matchesCommand(first, "ERR-42")).toBe(true);
    expect(matchesCommand(first, "AI-412")).toBe(true);
    expect(matchesCommand(first, "puuid")).toBe(true);
    expect(matchesCommand(first, "scout-web")).toBe(true);
    expect(matchesCommand(first, "Scout Web")).toBe(true);
    expect(matchesCommand(second, "ReferenceError")).toBe(true);
    expect(matchesCommand(second, "Go links")).toBe(true);
    expect(matchesCommand(second, "ERR-42")).toBe(false);
  });
});
