import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import {
  ChampionIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  ExploreMessageSchema,
  ExploreTraceEntrySchema,
  type CreationIntentKind,
  type ExploreMessage,
  type ExploreTraceEntry,
} from "@scout-for-lol/data";
import {
  CreationConfirmationView,
  type CreationDetails,
} from "#src/components/explore/intent/explore-creation-intent-card.tsx";
import { ExploreIntentCards } from "#src/components/explore/intent/explore-intent-cards.tsx";
import { ExploreTranscript } from "#src/components/explore/transcript/explore-transcript.tsx";
import {
  intentCardsFromTrace,
  type CreationIntentCardData,
} from "#src/lib/explore/explore-intent-cards.ts";
import type { CreationConfirmationOutcome } from "#src/lib/intent-confirmation.ts";
import { createStoryQueryClient } from "#src/lib/storybook/trpc-stub.ts";
import { TRPCProvider, trpcClient } from "#src/lib/query/trpc.ts";

const QUESTION_ID = "33333333-3333-4333-8333-333333333333";
const ANSWER_ID = "44444444-4444-4444-8444-444444444444";
const INTENT_ID = "55555555-5555-4555-8555-555555555555";
const GUILD_ID = DiscordGuildIdSchema.parse("1337623164146155593");
// The transcript renders against the real clock, so a fixture intent has to
// still be alive for the owner's card to read as pending.
const EXPIRES_AT = new Date(Date.now() + 9 * 60_000).toISOString();

function creationIntent(kind: CreationIntentKind): CreationIntentCardData {
  return {
    intentId: INTENT_ID,
    kind,
    guildId: GUILD_ID,
    expiresAt: EXPIRES_AT,
    summary: "A weekly KDA report in #general every Monday at 9am.",
  };
}

function creationTrace(kind: CreationIntentKind): ExploreTraceEntry[] {
  return [
    {
      toolCallId: "creation-call-1",
      toolName: `prepare_${kind}`,
      message: "Nothing has been created yet.",
      status: "succeeded",
      durationMs: 30,
      details: null,
      rawInput: null,
      rawOutput: {
        kind: "value",
        value: {
          kind: "creation_confirmation_required",
          message: "Nothing has been created yet.",
          intent: creationIntent(kind),
        },
        byteLength: 320,
      },
    },
  ];
}

function assistantMessage(trace: ExploreTraceEntry[]): ExploreMessage {
  return ExploreMessageSchema.parse({
    id: ANSWER_ID,
    role: "assistant",
    parentId: QUESTION_ID,
    content: "Ready when you are.",
    createdAt: "2026-08-14T12:00:30.000Z",
    trace,
  });
}

/**
 * The owner's transcript renders live cards, so it needs the query and tRPC
 * providers the page supplies. Nothing fetches: `renderToStaticMarkup` runs no
 * effects, so every card renders its unconfirmed state.
 */
function renderOwnerTranscript(
  trace: ExploreTraceEntry[],
  queryClient = new QueryClient(),
): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <MemoryRouter>
          <ExploreTranscript
            messages={[assistantMessage(trace)]}
            showRawTrace
            allowIntentActions
          />
        </MemoryRouter>
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

function renderView(props: {
  kind: CreationIntentKind;
  outcome: CreationConfirmationOutcome | null;
  expiresInMs: number;
  expired: boolean;
  confirming: boolean;
}): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <CreationConfirmationView
        intent={creationIntent(props.kind)}
        outcome={props.outcome}
        expiresInMs={props.expiresInMs}
        expired={props.expired}
        confirming={props.confirming}
        errorMessage={null}
        onConfirm={() => null}
      />
    </MemoryRouter>,
  );
}

function pendingView(kind: CreationIntentKind): string {
  return renderView({
    kind,
    outcome: null,
    expiresInMs: 9 * 60 * 1000,
    expired: false,
    confirming: false,
  });
}

function confirmedView(
  kind: CreationIntentKind,
  entityId: number,
  message = "Created.",
): string {
  return renderView({
    kind,
    outcome: {
      status: "confirmed",
      message,
      created: { entity: kind, entityId, guildId: GUILD_ID },
    },
    expiresInMs: 0,
    expired: true,
    confirming: false,
  });
}

describe("creation cards in the transcript", () => {
  test("reads one card per prepared creation and none from a refusal", () => {
    expect(intentCardsFromTrace(creationTrace("report"))).toEqual([
      { kind: "creation_intent", data: creationIntent("report") },
    ]);

    // A refusal carries `intent: null`, and must not produce an empty card.
    const refusedTrace: ExploreTraceEntry[] = [
      {
        toolCallId: "creation-call-1",
        toolName: "prepare_report",
        message: "Not a server you can create in.",
        status: "succeeded",
        durationMs: 30,
        details: null,
        rawInput: null,
        rawOutput: {
          kind: "value",
          value: {
            kind: "forbidden_target",
            message: "Not a server you can create in.",
            intent: null,
          },
          byteLength: 90,
        },
      },
    ];
    expect(intentCardsFromTrace(refusedTrace)).toEqual([]);
  });

  test("offers the confirmation to the owner and to nobody else", () => {
    // `allowIntentActions` is separate from raw inspection. A shared page
    // would invite a reader who is not the actor to press it.
    const owner = renderOwnerTranscript(creationTrace("competition"));
    expect(owner).toContain("A weekly KDA report in #general");
    expect(owner).toContain("Start it");
    expect(owner).toContain('data-confirmation-state="pending"');

    const shared = renderToStaticMarkup(
      <ExploreTranscript
        messages={[assistantMessage(creationTrace("competition"))]}
        showRawTrace
      />,
    );
    expect(shared).not.toContain("data-confirmation-state");
    expect(shared).not.toContain("Start it");
    expect(shared).not.toContain("A weekly KDA report in #general");
  });
});

const DARE_TERMS = {
  dareId: 42,
  revision: 1,
  canonicalScoutQl: "SELECT COUNT(*) >= 1 AS achieved FROM T1 p WHERE p.win",
  originalText: "dare RiverQuartz to win one",
  plainLanguage: "RiverQuartz wins at least one game.",
  semanticProofPlan: "Counts RiverQuartz's wins.",
  sqlIsBinding: true,
};

function dareTrace(kind: string, data: Record<string, unknown>) {
  return [
    ExploreTraceEntrySchema.parse({
      toolCallId: "dare-call-1",
      toolName: "prepare_dare_action",
      message: "Saved.",
      status: "succeeded",
      durationMs: 30,
      details: null,
      rawInput: null,
      rawOutput: {
        kind: "value",
        value: { kind, message: "Saved.", data: { ...DARE_TERMS, ...data } },
        byteLength: 320,
      },
    }),
  ];
}

function dareActionTrace(action: string, data: Record<string, unknown> = {}) {
  return dareTrace("confirmation_required", {
    ...data,
    action,
    intentId: INTENT_ID,
    expiresAt: EXPIRES_AT,
  });
}

describe("Dare cards in the transcript", () => {
  test("draws a draft without its query hash", () => {
    const markup = renderOwnerTranscript(
      dareTrace("created", {
        queryHash: "a".repeat(64),
        preview: { achieved: false },
        targetAliases: ["RiverQuartz"],
      }),
    );
    expect(markup).toContain('data-confirmation-state="draft"');
    expect(markup).toContain("RiverQuartz wins at least one game.");
    expect(markup).not.toContain("Stake");
    expect(
      JSON.stringify(
        intentCardsFromTrace(
          dareTrace("created", {
            queryHash: "a".repeat(64),
            preview: { achieved: false },
          }),
        ),
      ),
    ).not.toMatch(/queryHash|preview/u);
  });

  test("still draws a revision saved before revisions said who", () => {
    const markup = renderOwnerTranscript(dareTrace("revised", {}));
    expect(markup).toContain("Dare #42 draft");
    expect(markup).not.toContain(">Who<");
  });

  test.each([
    ["publish", "Publish it"],
    ["accept", "Accept it"],
    ["decline", "Decline it"],
    ["cancel", "Cancel the dare"],
  ])("offers %s", (action, label) => {
    const markup = renderOwnerTranscript(
      dareActionTrace(action, { targetAliases: ["TidalWren"] }),
    );
    expect(markup).toContain("TidalWren");
    expect(markup).toContain("Exact rule");
    expect(markup).toContain('data-confirmation-state="pending"');
    expect(markup).toContain(label);
  });

  test("opens an old action Scout has no record of without an error", () => {
    const queryClient = createStoryQueryClient([
      (trpc, client) => {
        client.setDefaultOptions({ queries: { retryOnMount: false } });
        client
          .getQueryCache()
          .build(client, {
            queryKey: trpc.explore.intentStatus.queryKey({
              intentId: INTENT_ID,
            }),
          })
          .setState({
            status: "error",
            error: new Error("Confirmation not found."),
          });
      },
    ]);
    const markup = renderOwnerTranscript(
      dareTrace("confirmation_required", {
        action: "accept",
        intentId: INTENT_ID,
        expiresAt: "2026-09-12T10:00:00.000Z",
      }),
      queryClient,
    );
    expect(markup).toContain(">Past<");
    expect(markup).not.toContain("Confirmation not found");
    expect(markup).not.toContain("Accept it");
  });

  test("opens a staked draft as a past card", () => {
    const [card] = intentCardsFromTrace(
      dareTrace("created", { openingStake: 20, targetAliases: ["Oakheart"] }),
    );
    expect(card?.kind).toBe("dare_past");
    const markup = renderOwnerTranscript(
      dareTrace("created", { openingStake: 20, targetAliases: ["Oakheart"] }),
    );
    expect(markup).toContain('data-confirmation-state="past"');
    expect(markup).toContain("20 BB");
  });

  test.each([
    ["fund", "Fund"],
    ["contribute", "Add to the stake"],
  ])("opens %s as a past card with no button", (action, label) => {
    const cards = renderToStaticMarkup(
      <ExploreIntentCards trace={dareActionTrace(action)} />,
    );
    expect(cards).toContain('data-confirmation-state="past"');
    expect(cards).toContain(label);
    expect(cards).not.toContain("left");
    expect(cards).not.toMatch(/Fund it|Add to it|Confirm/u);
  });
});

const CHANNEL = DiscordChannelIdSchema.parse("200000000000000001");

const COMPETITION = {
  facts: {
    kind: "competition",
    description: "Ranked only",
    criteria: {
      type: "MOST_WINS_CHAMPION",
      championId: ChampionIdSchema.parse(103),
      queues: ["solo"],
    },
    gameVariant: "MODERN",
    dates: {
      type: "FIXED_DATES",
      startDate: "2027-01-01T00:00:00.000Z",
      endDate: "2027-01-31T23:59:00.000Z",
    },
    timezone: "UTC",
    visibility: "INVITE_ONLY",
    players: {
      names: [
        "RiverQuartz",
        "TidalWren",
        "Oakheart",
        "FernHollow",
        "PebbleDrift",
      ],
      missing: 0,
    },
    maxParticipants: 100,
    standings: null,
  },
  values: { title: "January Ahri race", channelId: CHANNEL },
} satisfies CreationDetails;

function detailedView(
  overrides: Partial<React.ComponentProps<typeof CreationConfirmationView>>,
): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <CreationConfirmationView
        intent={creationIntent("competition")}
        outcome={null}
        expiresInMs={9 * 60 * 1000}
        expired={false}
        confirming={false}
        errorMessage={null}
        details={COMPETITION}
        server="Rift Study Group"
        channels={[{ id: CHANNEL, name: "general" }]}
        onEdit={() => null}
        onConfirm={() => null}
        {...overrides}
      />
    </MemoryRouter>,
  );
}

describe("CreationConfirmationView", () => {
  test("offers the prepared thing, saying it does not exist yet", () => {
    const markup = pendingView("report");
    expect(markup).toContain('data-confirmation-state="pending"');
    expect(markup).toContain("Create it");
    expect(markup).toContain("Not created");
    expect(markup).toContain("09:00");
    expect(markup).not.toContain("disabled");
    // Until the facts arrive, the prepared summary says what it is.
    expect(markup).toContain("A weekly KDA report in #general");
  });

  test("labels the ask per kind", () => {
    expect(pendingView("subscription")).toContain("Track them");
    expect(pendingView("subscription_update")).toContain("Update it");
    expect(pendingView("competition")).toContain("Start it");
  });

  test("shows the facts instead of the summary once they are all known", () => {
    const markup = detailedView({});
    expect(markup).toContain("January Ahri race");
    expect(markup).toContain("Most Ahri wins");
    expect(markup).toContain("#general");
    expect(markup).toContain("Rift Study Group");
    expect(markup).toContain("Change");
    expect(markup).not.toContain("A weekly KDA report");
  });

  test("keeps the summary when it cannot name the channel or server", () => {
    const summary = "A weekly KDA report in #general";
    expect(detailedView({ channels: [] })).toContain(summary);
    expect(detailedView({ server: undefined })).toContain(summary);
    expect(detailedView({ channels: [], namesLoading: true })).not.toContain(
      summary,
    );
  });

  test("offers no change once it is settled", () => {
    const markup = detailedView({
      outcome: {
        status: "confirmed",
        message: "Competition created.",
        created: { entity: "competition", entityId: 9, guildId: GUILD_ID },
      },
    });
    expect(markup).toContain("January Ahri race");
    expect(markup).not.toContain("<button");
  });

  test("disables the button while the confirmation is in flight", () => {
    const markup = renderView({
      kind: "report",
      outcome: null,
      expiresInMs: 60_000,
      expired: false,
      confirming: true,
    });
    expect(markup).toContain('data-confirmation-state="confirming"');
    expect(markup).toContain("Creating…");
    expect(markup).toContain("disabled");
  });

  test("deep-links each confirmed entity to where it now lives", () => {
    const report = confirmedView("report", 7, "Report created.");
    expect(report).toContain('data-confirmation-state="confirmed"');
    expect(report).toContain("Report created.");
    expect(report).toContain(`href="/g/${GUILD_ID}/reports/7"`);
    // A settled card drops the countdown rather than showing 00:00.
    expect(report).not.toContain(" left");
    expect(report).not.toContain("Not created");

    expect(confirmedView("competition", 12)).toContain(
      `href="/g/${GUILD_ID}/competitions/12"`,
    );
    // Subscriptions have no per-row page, so the list is the destination.
    expect(confirmedView("subscription", 4)).toContain(
      `href="/g/${GUILD_ID}/subscriptions"`,
    );
  });

  test("stops offering an expired confirmation", () => {
    const markup = renderView({
      kind: "subscription",
      outcome: null,
      expiresInMs: -1000,
      expired: true,
      confirming: false,
    });
    expect(markup).toContain('data-confirmation-state="expired"');
    expect(markup).toContain("Expired · Not tracked");
    expect(markup).not.toContain("<button");
  });

  test("reports a refusal without offering a retry that cannot succeed", () => {
    const markup = renderView({
      kind: "report",
      outcome: {
        status: "failed",
        reason: "limit_reached",
        message: "That server already has 25 reports.",
      },
      expiresInMs: 5 * 60 * 1000,
      expired: false,
      confirming: false,
    });
    expect(markup).toContain('data-confirmation-state="failed"');
    expect(markup).toContain("Not created");
    expect(markup).toContain("That server already has 25 reports.");
    expect(markup).not.toContain("<button");
  });
});
