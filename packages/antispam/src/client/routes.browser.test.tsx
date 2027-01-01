import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";
import { afterEach, describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { z } from "zod";
import "@shepherdjerred/console-ui/styles/index.css";
import {
  THEMES,
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setTheme,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import type { AppRouter } from "@shepherdjerred/antispam/router.ts";
import type {
  AccountPolicyItem,
  AliasStatsItem,
  OverviewOutput,
  RuleItem,
  VerdictItem,
} from "./format.ts";
import { createAntispamTestElement } from "./test-app.tsx";

const BatchInputSchema = z.record(z.string(), z.unknown());
const NOW = "2026-12-26T20:05:00.000Z";

type MockState = {
  overview: OverviewOutput;
  verdicts: VerdictItem[];
  accounts: AccountPolicyItem[];
  rules: RuleItem[];
  aliases: AliasStatsItem[];
  reconcileCalls: number;
};

type MockHandler = (state: MockState, input: unknown) => unknown;

function createMockState(): MockState {
  const now = "2026-12-26T20:00:00.000Z";
  return {
    overview: {
      totalVerdicts: 142,
      spamCaught: 38,
      shadowWouldMove: 12,
      movedCount: 24,
      rescuedCount: 2,
      falsePositiveRate: 0.014,
      cursorEventSeq: "98421",
      flags: {
        mode: "shadow",
        tier1Model: "gemini-2.5-flash-lite",
        tier2Model: "gemini-2.5-pro",
        confidenceThreshold: 0.85,
      },
    },
    verdicts: [
      {
        id: "verdict-1",
        accountId: "acct-personal",
        mailboxMessageId: "msg-1",
        mailboxEventSeq: "98420",
        stage: "stage2_tier1",
        tierUsed: "tier1",
        verdict: "llm_cold_outreach",
        confidence: 0.96,
        category: "cold_outreach",
        reason:
          "Unsolicited B2B SaaS sales pitch with synthetic personalization.",
        modelId: "gemini-2.5-flash-lite",
        actionStatus: "shadow_would_move",
        targetFolder: "Suspected Spam",
        mailboxActionId: null,
        aliasClass: "public_contact",
        deliveredTo: "hello@sjer.red",
        fromAddress: "alex@growth-outbound.example",
        subject: "Quick question about your engineering stack",
        excerptText:
          "Hi Jerred, loved your recent post! Can we grab 15 minutes?",
        pitchIndicators: ["15_min_call", "unsolicited_saas_pitch"],
        obfuscationFlags: [],
        authSummary: "spf=pass dkim=pass dmarc=pass",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "verdict-2",
        accountId: "acct-personal",
        mailboxMessageId: "msg-2",
        mailboxEventSeq: "98421",
        stage: "stage0_bypass",
        tierUsed: "none",
        verdict: "ham",
        confidence: 1,
        category: "allowlist",
        reason: "Sender matched verified allowlist.",
        modelId: null,
        actionStatus: "kept",
        targetFolder: null,
        mailboxActionId: null,
        aliasClass: "service_dedicated",
        deliveredTo: "github@sjer.red",
        fromAddress: "notifications@github.com",
        subject: "[shepherdjerred/monorepo] PR #1234 merged",
        excerptText: "Merged #1234 into main.",
        pitchIndicators: [],
        obfuscationFlags: [],
        authSummary: "spf=pass dkim=pass dmarc=pass",
        createdAt: now,
        updatedAt: now,
      },
    ],
    accounts: [
      {
        accountId: "acct-personal",
        emailAddress: "jerred@sjer.red",
        provider: "fastmail",
        mode: "shadow",
        targetFolder: "Suspected Spam",
        useNativeSpamFolder: true,
        recruitingPolicy: "separate_folder",
        referralPolicy: "keep_inbox",
        filterMarketing: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
    rules: [
      {
        id: "rule-1",
        kind: "allowlist",
        scopeAccountId: null,
        matchField: "from_domain",
        matchValue: "github.com",
        promptText: null,
        action: "keep",
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "rule-2",
        kind: "llm_prompt",
        scopeAccountId: "acct-personal",
        matchField: null,
        matchValue: null,
        promptText: "Treat SEO link-building offers as llm_cold_outreach.",
        action: "move_spam",
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
    aliases: [
      {
        id: "alias-1",
        accountId: "acct-personal",
        deliveredTo: "leaked-vendor@sjer.red",
        totalCount: 40,
        spamCount: 34,
        rescuedCount: 0,
        lastSeenAt: now,
      },
      {
        id: "alias-2",
        accountId: "acct-personal",
        deliveredTo: "github@sjer.red",
        totalCount: 120,
        spamCount: 0,
        rescuedCount: 0,
        lastSeenAt: now,
      },
    ],
    reconcileCalls: 0,
  };
}

function handleVerdictsList(state: MockState, input: unknown): VerdictItem[] {
  const parsed = z
    .object({
      verdict: z.string().optional(),
      actionStatus: z.string().optional(),
    })
    .parse(input ?? {});
  return state.verdicts.filter(
    (item) =>
      (parsed.verdict === undefined || item.verdict === parsed.verdict) &&
      (parsed.actionStatus === undefined ||
        item.actionStatus === parsed.actionStatus),
  );
}

function handleVerdictUndo(state: MockState, input: unknown): VerdictItem {
  const { id } = z.object({ id: z.string() }).parse(input);
  const item = state.verdicts.find((entry) => entry.id === id);
  if (item === undefined) throw new Error(`Verdict not found: ${id}`);
  const updated: VerdictItem = { ...item, actionStatus: "undone" };
  state.verdicts = state.verdicts.map((entry) =>
    entry.id === id ? updated : entry,
  );
  return updated;
}

function handleRescueAndAllow(state: MockState, input: unknown) {
  const { id } = z
    .object({ id: z.string(), allowScope: z.enum(["sender", "domain"]) })
    .parse(input);
  const item = state.verdicts.find((entry) => entry.id === id);
  if (item === undefined) throw new Error(`Verdict not found: ${id}`);
  const updated: VerdictItem = { ...item, actionStatus: "rescued" };
  state.verdicts = state.verdicts.map((entry) =>
    entry.id === id ? updated : entry,
  );
  const rule: RuleItem = {
    id: `rule-allow-${id}`,
    kind: "allowlist",
    scopeAccountId: item.accountId,
    matchField: "from_address",
    matchValue: item.fromAddress,
    promptText: null,
    action: "keep",
    enabled: true,
    createdAt: NOW,
    updatedAt: NOW,
  };
  state.rules = [...state.rules, rule];
  return { verdict: updated, rule };
}

function handleUpdatePolicy(
  state: MockState,
  input: unknown,
): AccountPolicyItem {
  const parsed = z
    .object({
      accountId: z.string(),
      mode: z.enum(["disabled", "shadow", "active"]).optional(),
      useNativeSpamFolder: z.boolean().optional(),
      recruitingPolicy: z
        .enum(["keep_inbox", "separate_folder", "suspected_spam"])
        .optional(),
      referralPolicy: z
        .enum(["keep_inbox", "separate_folder", "suspected_spam"])
        .optional(),
      filterMarketing: z.boolean().optional(),
    })
    .parse(input);
  const existing = state.accounts.find(
    (account) => account.accountId === parsed.accountId,
  );
  if (existing === undefined) {
    throw new Error(`Account not found: ${parsed.accountId}`);
  }
  const updated: AccountPolicyItem = {
    ...existing,
    ...(parsed.mode === undefined ? {} : { mode: parsed.mode }),
    ...(parsed.useNativeSpamFolder === undefined
      ? {}
      : { useNativeSpamFolder: parsed.useNativeSpamFolder }),
    ...(parsed.recruitingPolicy === undefined
      ? {}
      : { recruitingPolicy: parsed.recruitingPolicy }),
    ...(parsed.referralPolicy === undefined
      ? {}
      : { referralPolicy: parsed.referralPolicy }),
    ...(parsed.filterMarketing === undefined
      ? {}
      : { filterMarketing: parsed.filterMarketing }),
    updatedAt: NOW,
  };
  state.accounts = state.accounts.map((account) =>
    account.accountId === parsed.accountId ? updated : account,
  );
  return updated;
}

function handleRuleUpsert(state: MockState, input: unknown): RuleItem {
  const parsed = z
    .object({
      id: z.string().optional(),
      kind: z.enum([
        "allowlist",
        "blocklist",
        "alias_quarantine",
        "llm_prompt",
      ]),
      scopeAccountId: z.string().nullable().optional(),
      matchField: z.string().nullable().optional(),
      matchValue: z.string().nullable().optional(),
      promptText: z.string().nullable().optional(),
      action: z.enum(["keep", "move_spam", "escalate"]),
      enabled: z.boolean().optional(),
    })
    .parse(input);
  const id = parsed.id ?? `rule-${String(state.rules.length + 1)}`;
  const saved: RuleItem = {
    id,
    kind: parsed.kind,
    scopeAccountId: parsed.scopeAccountId ?? null,
    matchField: parsed.matchField ?? null,
    matchValue: parsed.matchValue ?? null,
    promptText: parsed.promptText ?? null,
    action: parsed.action,
    enabled: parsed.enabled ?? true,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const exists = state.rules.some((rule) => rule.id === id);
  state.rules = exists
    ? state.rules.map((rule) => (rule.id === id ? saved : rule))
    : [...state.rules, saved];
  return saved;
}

const MOCK_HANDLERS: Readonly<Record<string, MockHandler>> = {
  overview: (state) => state.overview,
  "corpus.stats": () => ({
    totalLabeled: 0,
    correctionsCount: 0,
    byVerdict: {},
  }),
  "verdicts.list": handleVerdictsList,
  "verdicts.undo": handleVerdictUndo,
  "verdicts.rescueAndAllow": handleRescueAndAllow,
  "accounts.list": (state) => state.accounts,
  "accounts.updatePolicy": handleUpdatePolicy,
  "rules.list": (state) => state.rules,
  "rules.upsert": handleRuleUpsert,
  "rules.delete": (state, input) => {
    const { id } = z.object({ id: z.string() }).parse(input);
    state.rules = state.rules.filter((rule) => rule.id !== id);
    return { deleted: true };
  },
  "aliases.list": (state) => state.aliases,
  "reconcile.trigger": (state) => {
    state.reconcileCalls += 1;
    return {
      processed: 5,
      lastEventSeq: "98426",
      verdictsCreated: 2,
      feedbackRecorded: 1,
    };
  },
};

function dispatchMock(
  state: MockState,
  procedure: string,
  input: unknown,
): unknown {
  const handler = MOCK_HANDLERS[procedure];
  if (handler === undefined) {
    throw new Error(`Unhandled tRPC procedure: ${procedure}`);
  }
  return handler(state, input);
}

function createMockFetch(
  state: MockState,
): NonNullable<Parameters<typeof httpBatchLink>[0]["fetch"]> {
  return async (input, init) => {
    const url = new URL(
      input instanceof Request
        ? input.url
        : typeof input === "string"
          ? input
          : input.toString(),
    );
    const procedures = url.pathname.replace(/^\/trpc\//u, "").split(",");
    let parsedInputs: Record<string, unknown> = {};
    const method =
      input instanceof Request ? input.method : (init?.method ?? "GET");
    if (method === "POST") {
      const rawBody =
        input instanceof Request
          ? await input.text()
          : typeof init?.body === "string"
            ? init.body
            : "";
      if (rawBody !== "") {
        parsedInputs = BatchInputSchema.parse(JSON.parse(rawBody));
      }
    } else {
      const rawInputParam = url.searchParams.get("input");
      if (rawInputParam !== null) {
        parsedInputs = BatchInputSchema.parse(JSON.parse(rawInputParam));
      }
    }
    return Response.json(
      procedures.map((procedure, index) => ({
        result: {
          data: dispatchMock(state, procedure, parsedInputs[String(index)]),
        },
      })),
    );
  };
}

async function renderAppAt(initialEntry: string, state = createMockState()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const trpcClient = createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpBatchLink({
        url: "http://antispam.local/trpc",
        fetch: createMockFetch(state),
      }),
    ],
  });
  const element = await createAntispamTestElement({
    entry: initialEntry,
    queryClient,
    trpcClient,
  });
  const screen = await render(element);
  return { screen, state };
}

afterEach(async () => {
  delete document.documentElement.dataset["theme"];
  await setViewport();
});

describe.each(THEMES)("antispam routes in %s mode", (theme) => {
  test("renders Verdicts (/) with overview, table, and no axe violations", async () => {
    setTheme(theme);
    await setViewport(VIEWPORTS.desktop);
    const { screen } = await renderAppAt("/");

    await expect
      .element(screen.getByRole("heading", { name: "Verdicts" }))
      .toBeVisible();
    await expect
      .element(screen.getByText("alex@growth-outbound.example"))
      .toBeVisible();
    await expect
      .element(screen.getByText("notifications@github.com"))
      .toBeVisible();
    expectNoHorizontalOverflow();
    await expectNoAxeViolations();
  });

  test("renders Rules & Policies (/rules) with accounts, form, rules, and no axe violations", async () => {
    setTheme(theme);
    await setViewport(VIEWPORTS.desktop);
    const { screen } = await renderAppAt("/rules");

    await expect
      .element(screen.getByRole("heading", { name: "Rules & Policies" }))
      .toBeVisible();
    await expect.element(screen.getByText("jerred@sjer.red")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Treat SEO link-building offers as llm_cold_outreach.",
        ),
      )
      .toBeVisible();
    expectNoHorizontalOverflow();
    await expectNoAxeViolations();
  });

  test("renders Aliases & Health (/aliases) with noisy aliases, flags, and no axe violations", async () => {
    setTheme(theme);
    await setViewport(VIEWPORTS.desktop);
    const { screen } = await renderAppAt("/aliases");

    await expect
      .element(screen.getByRole("heading", { name: "Aliases & Health" }))
      .toBeVisible();
    await expect.element(screen.getByText("98421")).toBeVisible();
    await expect
      .element(screen.getByText("leaked-vendor@sjer.red"))
      .toBeVisible();
    expectNoHorizontalOverflow();
    await expectNoAxeViolations();
  });
});

describe("antispam interactions", () => {
  test("triggers reconcile and 1-click rescue & allow sender", async () => {
    await setViewport(VIEWPORTS.desktop);
    const { screen, state } = await renderAppAt("/");

    await expect
      .element(screen.getByText("alex@growth-outbound.example"))
      .toBeVisible();

    await screen.getByRole("button", { name: "Reconcile now" }).click();
    await expect
      .element(screen.getByText(/Reconciled 5 events/u))
      .toBeVisible();
    expect(state.reconcileCalls).toBe(1);

    await screen.getByRole("button", { name: "Rescue & Allow Sender" }).click();
    await expect
      .element(
        screen.getByText(
          "Rescued and allowlisted alex@growth-outbound.example.",
        ),
      )
      .toBeVisible();
  });
});
