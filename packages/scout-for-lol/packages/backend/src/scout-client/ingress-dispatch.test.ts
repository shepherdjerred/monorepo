import { describe, expect, test } from "vitest";
import {
  RawMatchSchema,
  ScoutClientObservationBatchSchema,
} from "@scout-for-lol/data";
import { evaluateClientPostGames } from "./dispatch-policy.ts";
import { acceptedClientBindingMatchIds } from "./accepted-observations.ts";
import { LOCAL_CANONICAL_DELAY_MS } from "#src/evidence/source-grace.ts";
import {
  selectEndOfGameDispatches,
  withEndOfGameDispatches,
} from "./end-of-game/dispatch.ts";
import { aliasedLcuBundle } from "#src/testing/report-lake/lcu-bundle-fixtures.ts";
import {
  classicEndOfGameBlock,
  classicGameflow,
  classicMatchId,
  type EndOfGameBlockFixture,
} from "#src/testing/scout-client/end-of-game-fixtures.ts";
import {
  END_OF_GAME_DEADLINE_MS,
  asRanked,
  observerOf,
  rankedGameflow,
} from "#src/testing/scout-client/end-of-game-uploads.ts";

const fixture = RawMatchSchema.parse(
  await Bun.file("../../testdata/rift.json").json(),
);
const now = new Date(fixture.info.gameEndTimestamp + 60_000);

function observation(args: {
  readonly observationId: string;
  readonly sequence: number;
  readonly resource: string;
  readonly payload?: unknown;
}) {
  return {
    protocolVersion: 1,
    schemaVersion: 1,
    observationId: args.observationId,
    sequence: args.sequence,
    capturedAt: now.toISOString(),
    appVersion: "0.1.0",
    kind: "post_game",
    platformId: fixture.info.platformId,
    localPuuid: fixture.metadata.participants[0],
    gameId: fixture.info.gameId.toString(),
    payload: {
      resource: args.resource,
      data: args.payload ?? fixture,
    },
  } as const;
}

function accepted(observationId: string) {
  return { observationId, outcome: "accepted" } as const;
}

function acceptedDispatches(
  batch: Parameters<typeof evaluateClientPostGames>[0],
  receipts: Parameters<typeof evaluateClientPostGames>[1],
  at: Date,
) {
  return evaluateClientPostGames(batch, receipts, at, new Map()).dispatches;
}

describe("native match dispatch selection", () => {
  test("classifies recent match history as a silent backfill", () => {
    const row = observation({
      observationId: "00000000-0000-4000-8000-000000000001",
      sequence: 1,
      resource: `match_history_game:${fixture.info.gameId.toString()}`,
    });
    const batch = ScoutClientObservationBatchSchema.parse({
      observations: [row],
    });

    expect(
      acceptedDispatches(batch, [accepted(row.observationId)], now),
    ).toEqual([
      {
        riotMatchId: fixture.metadata.matchId,
        sourcePuuid: fixture.metadata.participants[0],
        deliveryMode: "silent-backfill",
        gameEndTimestamp: fixture.info.gameEndTimestamp,
        readyAt: new Date(
          now.getTime() + LOCAL_CANONICAL_DELAY_MS,
        ).toISOString(),
        completionTargets: [],
        orderingAssured: false,
      },
    ]);
  });

  test("lets an observed completion upgrade the same historical match to live", () => {
    const historical = observation({
      observationId: "00000000-0000-4000-8000-000000000002",
      sequence: 2,
      resource: `match_history_game:${fixture.info.gameId.toString()}`,
    });
    const completed = observation({
      observationId: "00000000-0000-4000-8000-000000000003",
      sequence: 3,
      resource: "post_game",
    });
    const batch = ScoutClientObservationBatchSchema.parse({
      observations: [historical, completed],
    });

    expect(
      acceptedDispatches(
        batch,
        [accepted(historical.observationId), accepted(completed.observationId)],
        now,
      ),
    ).toMatchObject([{ deliveryMode: "live" }]);
  });

  test("makes a custom ready at once instead of waiting for Riot", () => {
    const custom = RawMatchSchema.parse({
      ...fixture,
      info: { ...fixture.info, queueId: 0, gameType: "CUSTOM_GAME" },
    });
    const completed = observation({
      observationId: "00000000-0000-4000-8000-000000000009",
      sequence: 9,
      resource: "post_game",
      payload: custom,
    });
    const batch = ScoutClientObservationBatchSchema.parse({
      observations: [completed],
    });

    expect(
      acceptedDispatches(batch, [accepted(completed.observationId)], now),
    ).toMatchObject([{ readyAt: now.toISOString() }]);
  });

  test("recovers a delayed completion silently and rejects a future game end", () => {
    const row = observation({
      observationId: "00000000-0000-4000-8000-000000000010",
      sequence: 10,
      resource: "post_game",
    });
    const batch = ScoutClientObservationBatchSchema.parse({
      observations: [row],
    });
    expect(
      acceptedDispatches(
        batch,
        [accepted(row.observationId)],
        new Date(now.getTime() + 3_600_000),
      ),
    ).toMatchObject([{ deliveryMode: "silent-backfill" }]);
    expect(
      acceptedDispatches(
        batch,
        [accepted(row.observationId)],
        new Date(now.getTime() - 3_600_000),
      ),
    ).toEqual([]);
  });

  test("does not dispatch partial or quarantined evidence", () => {
    const partial = observation({
      observationId: "00000000-0000-4000-8000-000000000004",
      sequence: 4,
      resource: `match_history_game:${fixture.info.gameId.toString()}`,
      payload: {
        gameId: fixture.info.gameId,
        platformId: fixture.info.platformId,
        participants: [],
      },
    });
    const quarantined = observation({
      observationId: "00000000-0000-4000-8000-000000000005",
      sequence: 5,
      resource: "post_game",
    });
    const batch = ScoutClientObservationBatchSchema.parse({
      observations: [partial, quarantined],
    });

    expect(
      acceptedDispatches(
        batch,
        [
          accepted(partial.observationId),
          { observationId: quarantined.observationId, outcome: "quarantined" },
        ],
        now,
      ),
    ).toEqual([]);
  });

  test("retains a partial live match identity for late-binding reconciliation", () => {
    const partial = observation({
      observationId: "00000000-0000-4000-8000-000000000006",
      sequence: 6,
      resource: "post_game",
      payload: {
        gameId: fixture.info.gameId,
        platformId: fixture.info.platformId,
        participants: fixture.info.participants.map(({ puuid }) => ({ puuid })),
      },
    });
    const batch = ScoutClientObservationBatchSchema.parse({
      observations: [partial],
    });

    expect(
      acceptedDispatches(batch, [accepted(partial.observationId)], now),
    ).toEqual([]);
    expect(
      acceptedClientBindingMatchIds(batch, [accepted(partial.observationId)]),
    ).toEqual([fixture.metadata.matchId]);
  });
});

const MINUTE = 60_000;

/**
 * The Classic game's uploads, ending at the bundle's own end so both are live
 * completions at `uploadedAt`.
 */
async function classicUploads(edit?: (block: EndOfGameBlockFixture) => void) {
  const bundle = await aliasedLcuBundle("lcu-postgame-classic");
  const block = await classicEndOfGameBlock();
  block.endOfGameTimestamp = bundle.timing.gameEndTimestamp;
  edit?.(block);
  const uploadedAt = new Date(bundle.timing.gameEndTimestamp + MINUTE);
  const row = (observationId: string, sequence: number, data: unknown) =>
    ({
      protocolVersion: 1,
      schemaVersion: 1,
      observationId,
      sequence,
      capturedAt: uploadedAt.toISOString(),
      appVersion: "0.1.0",
      kind: "post_game",
      platformId: "NA1",
      localPuuid: observerOf(block),
      gameId: block.gameId.toString(),
      payload: { resource: "post_game", data },
    }) as const;
  return {
    block,
    uploadedAt,
    endOfGame: row("00000000-0000-4000-8000-0000000000e1", 21, block),
    bundle: row("00000000-0000-4000-8000-0000000000b1", 22, bundle),
  };
}

/** What ingress dispatches: complete bundles, with end-of-game records merged in. */
function dispatch(
  rows: readonly { readonly observationId: string }[],
  uploadedAt: Date,
  gameflows: ReadonlyMap<string, readonly unknown[]>,
  deadlineMs = END_OF_GAME_DEADLINE_MS,
) {
  const batch = ScoutClientObservationBatchSchema.parse({ observations: rows });
  const receipts = rows.map((row) => accepted(row.observationId));
  return withEndOfGameDispatches(
    {
      dispatches: acceptedDispatches(batch, receipts, uploadedAt),
      evaluations: [],
      games: new Map(),
    },
    selectEndOfGameDispatches(batch, receipts, {
      now: uploadedAt,
      identities: new Map(),
      endOfGame: { gameflows, deadlineMs },
    }),
  ).dispatches;
}

describe("end-of-game-only dispatch", () => {
  test("dispatches the block alone, ready when the record may freeze", async () => {
    const { block, uploadedAt, endOfGame } = await classicUploads();

    expect(
      dispatch(
        [endOfGame],
        uploadedAt,
        new Map([[endOfGame.observationId, [classicGameflow(block)]]]),
      ),
    ).toEqual([
      {
        riotMatchId: await classicMatchId(),
        sourcePuuid: observerOf(block),
        deliveryMode: "live",
        gameEndTimestamp: block.endOfGameTimestamp,
        readyAt: new Date(
          uploadedAt.getTime() + END_OF_GAME_DEADLINE_MS,
        ).toISOString(),
        completionTargets: [],
        orderingAssured: false,
      },
    ]);
  });

  test("dispatches nothing for a block with no gameflow session to convert with", async () => {
    const { uploadedAt, endOfGame } = await classicUploads();

    expect(dispatch([endOfGame], uploadedAt, new Map())).toEqual([]);
  });

  test("never readies a record before Riot's first refusal on a queue Riot publishes", async () => {
    const { block, uploadedAt, endOfGame } = await classicUploads(asRanked);

    expect(
      dispatch(
        [endOfGame],
        uploadedAt,
        new Map([[endOfGame.observationId, [rankedGameflow(block)]]]),
        MINUTE,
      ),
    ).toMatchObject([
      {
        readyAt: new Date(
          uploadedAt.getTime() + LOCAL_CANONICAL_DELAY_MS,
        ).toISOString(),
      },
    ]);
  });

  test("a bundle for the same game is the one dispatch, at the bundle's readiness", async () => {
    const { block, uploadedAt, endOfGame, bundle } = await classicUploads();
    const gameflows = new Map([
      [endOfGame.observationId, [classicGameflow(block)]],
    ]);
    const bundleAlone = dispatch([bundle], uploadedAt, gameflows);

    expect(bundleAlone).toHaveLength(1);
    expect(dispatch([endOfGame, bundle], uploadedAt, gameflows)).toEqual(
      bundleAlone,
    );
    expect(dispatch([bundle, endOfGame], uploadedAt, gameflows)).toEqual(
      bundleAlone,
    );
  });

  test("counts a converted block once, as an end-of-game outcome of its real queue, with its game", async () => {
    const { block, uploadedAt, endOfGame } = await classicUploads();
    const batch = ScoutClientObservationBatchSchema.parse({
      observations: [endOfGame],
    });
    const receipts = [accepted(endOfGame.observationId)];
    const unconverted = {
      observationId: endOfGame.observationId,
      outcome: "end_of_game",
      gameKind: "unknown",
    } as const;

    const merged = withEndOfGameDispatches(
      { dispatches: [], evaluations: [unconverted], games: new Map() },
      selectEndOfGameDispatches(batch, receipts, {
        now: uploadedAt,
        identities: new Map(),
        endOfGame: {
          gameflows: new Map([
            [endOfGame.observationId, [classicGameflow(block)]],
          ]),
          deadlineMs: END_OF_GAME_DEADLINE_MS,
        },
      }),
    );

    expect(merged.evaluations).toEqual([
      { ...unconverted, gameKind: "classic" },
    ]);
    // Clash shadowing reads every dispatched game from `games`.
    expect([...merged.games.keys()]).toEqual([await classicMatchId()]);
  });
});
