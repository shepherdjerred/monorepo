import {
  createShortcutRegistry,
  type ShortcutEvent,
  type ShortcutKeyTarget,
} from "@shepherdjerred/console-ui";
import type {
  AdminMessageSummary,
  AdminOverviewResponse,
} from "@shepherdjerred/mail/shared/contract.ts";
import { describe, expect, test, vi } from "vitest";

import {
  buildMailRetryCommand,
  buildMailShowCommand,
  buildOutboxLiveStatus,
  stepPreviewMessageId,
} from "./mail-cli.ts";
import {
  buildMailPaletteSections,
  registerMailShortcuts,
} from "./shortcuts.ts";

function makeFakeTarget(): {
  readonly target: ShortcutKeyTarget;
  readonly dispatch: (
    key: string,
    overrides?: Partial<ShortcutEvent>,
  ) => { readonly prevented: boolean };
} {
  const listeners = new Set<(event: ShortcutEvent) => void>();
  return {
    target: {
      addEventListener: (_type, listener) => {
        listeners.add(listener);
      },
      removeEventListener: (_type, listener) => {
        listeners.delete(listener);
      },
    },
    dispatch: (key, overrides = {}) => {
      let prevented = false;
      const event: ShortcutEvent = {
        key,
        code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: key === "?",
        target: null,
        defaultPrevented: false,
        isComposing: false,
        preventDefault: () => {
          prevented = true;
        },
        ...overrides,
      };
      for (const listener of listeners) {
        listener(event);
      }
      return { prevented };
    },
  };
}

const SAMPLE_OVERVIEW: AdminOverviewResponse = {
  counts: {
    all: 10,
    queued: 0,
    sending: 0,
    retrying: 0,
    active: 0,
    sent: 10,
    failed: 0,
    sent24h: 10,
    failed24h: 0,
  },
  relay: {
    enabled: true,
    upstreamHost: "smtp.fastmail.com",
    upstreamPort: 587,
    smtpListenerPort: 25,
    smtpTlsCertExpiresAt: null,
    retentionDays: 30,
  },
  clients: [],
};

const SAMPLE_MESSAGES: readonly AdminMessageSummary[] = [
  {
    id: "msg_1",
    clientId: "alert-dashboard",
    protocol: "http",
    rfcMessageId: "<msg_1@mail.sjer.red>",
    mailFrom: "ops@sjer.red",
    recipients: ["jerred@sjer.red"],
    fromHeader: "Hub Ops <ops@sjer.red>",
    toHeader: "jerred@sjer.red",
    subject: "Daily digest",
    tag: "digest",
    sizeBytes: 1024,
    status: "sent",
    attemptCount: 1,
    nextAttemptAt: "2026-12-26T10:00:00.000Z",
    createdAt: "2026-12-26T10:00:00.000Z",
    updatedAt: "2026-12-26T10:00:01.000Z",
    sentAt: "2026-12-26T10:00:01.000Z",
    failedAt: null,
    lastSmtpCode: 250,
    lastSmtpResponse: "2.0.0 Ok",
    lastError: null,
  },
  {
    id: "msg_2",
    clientId: "temporal",
    protocol: "smtp",
    rfcMessageId: "<msg_2@mail.sjer.red>",
    mailFrom: "reports@sjer.red",
    recipients: ["jerred@sjer.red", "backup@sjer.red"],
    fromHeader: "Reports <reports@sjer.red>",
    toHeader: "jerred@sjer.red, backup@sjer.red",
    subject: "",
    tag: null,
    sizeBytes: 2048,
    status: "failed",
    attemptCount: 3,
    nextAttemptAt: "2026-12-26T11:00:00.000Z",
    createdAt: "2026-12-26T10:30:00.000Z",
    updatedAt: "2026-12-26T11:00:00.000Z",
    sentAt: null,
    failedAt: "2026-12-26T11:00:00.000Z",
    lastSmtpCode: 550,
    lastSmtpResponse: "5.1.1 Rejected",
    lastError: "Rejected",
  },
];

describe("Mail CLI commands and preview stepping", () => {
  test("builds toolkit mail show and retry commands with safe shell quoting", () => {
    expect(buildMailShowCommand("msg_failed_3")).toBe(
      "toolkit mail show msg_failed_3",
    );
    expect(buildMailRetryCommand("msg_failed_3")).toBe(
      "toolkit mail retry msg_failed_3",
    );
    expect(buildMailRetryCommand("msg with spaces")).toBe(
      "toolkit mail retry 'msg with spaces'",
    );
    expect(buildMailShowCommand("bad'id")).toBe(
      String.raw`toolkit mail show 'bad'\''id'`,
    );
  });

  test("steps backward ([) and forward (]) through message IDs with boundary clamping", () => {
    const list = [{ id: "m1" }, { id: "m2" }, { id: "m3" }];
    expect(stepPreviewMessageId(list, "m1", "prev")).toBe("m1");
    expect(stepPreviewMessageId(list, "m1", "next")).toBe("m2");
    expect(stepPreviewMessageId(list, "m2", "prev")).toBe("m1");
    expect(stepPreviewMessageId(list, "m2", "next")).toBe("m3");
    expect(stepPreviewMessageId(list, "m3", "next")).toBe("m3");
    expect(stepPreviewMessageId(list, null, "next")).toBeNull();
    expect(stepPreviewMessageId(list, "missing", "next")).toBeNull();
    expect(stepPreviewMessageId([], "m1", "prev")).toBeNull();
  });

  test("builds live StatusDot state only when queued or sending messages exist", () => {
    expect(buildOutboxLiveStatus(undefined)).toBeNull();
    expect(buildOutboxLiveStatus(SAMPLE_OVERVIEW)).toBeNull();
    expect(
      buildOutboxLiveStatus({
        ...SAMPLE_OVERVIEW,
        counts: { ...SAMPLE_OVERVIEW.counts, retrying: 3, active: 3 },
      }),
    ).toBeNull();
    expect(
      buildOutboxLiveStatus({
        ...SAMPLE_OVERVIEW,
        counts: { ...SAMPLE_OVERVIEW.counts, queued: 2, active: 2 },
      }),
    ).toEqual({ state: "connecting", label: "2 queued" });
    expect(
      buildOutboxLiveStatus({
        ...SAMPLE_OVERVIEW,
        counts: { ...SAMPLE_OVERVIEW.counts, sending: 1, active: 1 },
      }),
    ).toEqual({ state: "live", label: "1 sending" });
    expect(
      buildOutboxLiveStatus({
        ...SAMPLE_OVERVIEW,
        counts: { ...SAMPLE_OVERVIEW.counts, sending: 2, queued: 3, active: 5 },
      }),
    ).toEqual({ state: "live", label: "2 sending · 3 queued" });
  });
});

describe("Mail shortcut registry and local command palette sections", () => {
  test("registers g-chords, /, ?, and sheet-documented navigation shortcuts", () => {
    const { target, dispatch } = makeFakeTarget();
    const registry = createShortcutRegistry({
      target,
      groups: ["Navigation", "Outbox", "General"],
    });
    const navigate = vi.fn();
    const focusSearch = vi.fn();
    const openShortcuts = vi.fn();

    const unregister = registerMailShortcuts(registry, {
      navigate,
      focusSearch,
      openShortcuts,
    });

    dispatch("g");
    dispatch("f");
    expect(navigate).toHaveBeenCalledWith("/?status=failed");

    dispatch("/");
    expect(focusSearch).toHaveBeenCalledTimes(1);

    dispatch("?");
    expect(openShortcuts).toHaveBeenCalledTimes(1);

    const sheet = registry.sheet();
    expect(sheet.map((group) => group.group)).toEqual([
      "Navigation",
      "Outbox",
      "General",
    ]);
    const outboxKeys = sheet
      .find((group) => group.group === "Outbox")
      ?.shortcuts.map((shortcut) => shortcut.keys);
    expect(outboxKeys).toEqual(["j", "k", "[", "]"]);

    unregister();
  });

  test("builds deduplicated local Messages section in CommandPalette", () => {
    const onNavigate = vi.fn();
    const sections = buildMailPaletteSections({
      messages: [SAMPLE_MESSAGES[0]!, SAMPLE_MESSAGES[1]!, SAMPLE_MESSAGES[0]!],
      onNavigate,
    });

    expect(sections.map((section) => section.heading)).toEqual([
      "Outbox",
      "Senders",
      "Messages",
    ]);
    const messagesSection = sections[2];
    expect(messagesSection?.items).toHaveLength(2);
    expect(messagesSection?.items[0]).toMatchObject({
      id: "mail:message:msg_1",
      label: "Daily digest",
      detail: "Hub · Sent · jerred@sjer.red",
      href: "/messages/msg_1",
    });
    expect(messagesSection?.items[1]).toMatchObject({
      id: "mail:message:msg_2",
      label: "(no subject)",
      detail: "Temporal · Failed · jerred@sjer.red +1",
      href: "/messages/msg_2",
    });
    expect(messagesSection?.items[0]?.keywords).toContain("msg_1");
    expect(messagesSection?.items[0]?.keywords).toContain("digest");

    messagesSection?.items[0]?.run?.(undefined);
    expect(onNavigate).toHaveBeenCalledWith("/messages/msg_1");
  });
});
