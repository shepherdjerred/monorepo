import * as Sentry from "@sentry/bun";
import { LIVE_GAME_CHECKS_PER_SCAN } from "@scout-for-lol/data/polling-config.ts";
import {
  RiotMatchIdSchema,
  type NotificationIntentKey,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import {
  LeaguePuuidSchema,
  type LeaguePuuid,
} from "@scout-for-lol/domain/identity/league-account.ts";
import {
  ScoutFanOutResultSchema,
  ScoutPrematchScanResultSchema,
  type ScoutFanOutResult,
  type ScoutPrematchScanResult,
} from "@scout-for-lol/temporal/activity-contracts";
import {
  ScoutPrematchGameRefSchema,
  SCOUT_PAGE_MAX,
  type ScoutPrematchGameRef,
} from "@scout-for-lol/temporal/pipeline-contracts";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { markLiveChecked } from "#src/database/account-cursors.ts";
import type { PollableRiotAccount } from "#src/database/tenancy/scope.ts";
import { unscopedPrisma } from "#src/database/tenancy/unscoped.ts";
import { getPollableRiotAccounts } from "#src/database/player-accounts.ts";
import { listIntentsForMatch } from "#src/database/durable/intent-repository.ts";
import type { MatchNotificationIntentRecord } from "#src/database/durable/intent-row.ts";
import { getActiveServerIds } from "#src/discord/utils/guild-membership.ts";
import { prematchDeliveryKeyPrefix } from "#src/durable/match/delivery-intents.ts";
import { resolvePrematch as getActiveGame } from "#src/evidence/prematch.ts";
import { selectLiveCheckAccounts } from "#src/temporal/prematch/live-check-selection.ts";
import { LIVE_GAME_TTL_MS } from "#src/temporal/prematch/prematch-intents.ts";
import { createLogger } from "#src/logger.ts";
import { prematchDetectionsTotal } from "#src/metrics/index.ts";
import {
  rawArchiveReceiptKind,
  storedRawArchiveDescriptor,
} from "#src/report-lake/durable-receipts.ts";
import { readArchivedPrematchSnapshot } from "#src/report-lake/receipted-archive.ts";
import { CircuitBreaker } from "#src/utils/circuit-breaker.ts";
import { DRIVABLE_INTENT_STATES } from "#src/temporal/match/match-reads.ts";
import { isPrematchRosterReady } from "#src/evidence/prematch-roster.ts";

/**
 * The V2 prematch path's reads: which live games exist, and what one game's
 * durable state calls for next.
 *
 * Both results are parsed through their frozen contract schemas before they
 * leave, for the reason the per-match reads are: these are the answers a
 * Workflow makes decisions from, and a page that quietly exceeded its budget
 * or an intent key a Workflow ID cannot carry would otherwise become a
 * Workflow-side failure — or a silently truncated fan-out — rather than a
 * named failure here.
 */

const logger = createLogger("scout-v2-prematch-reads");

/**
 * The spectator API's own breaker, kept apart from v1's by name so the two
 * pipelines' outage signals stay distinguishable on the same dashboard.
 *
 * `getActiveGame` deliberately reports upstream 5xx without touching Bugsink
 * and leaves the judgement to its caller, so without a breaker a spectator
 * outage would be invisible here. It also stops a poll from spending its whole
 * budget on fifty reads that are already failing.
 */
const spectatorCircuit = new CircuitBreaker("spectator-api-v2");

/** How far into a game its spectator roster may still gain players. */
const ROSTER_FILL_SECONDS = 180;

/**
 * What one account's spectator read found.
 *
 * `idle` covers both "not in a game" and "in a game whose roster never
 * filled": a game against bots counts as filled only once a tracked player's
 * client has reported the bots Riot leaves out.
 *
 * `filling` is a game that is just starting and whose roster may still fill.
 * It is not surfaced: the per-game Workflow ID would be claimed by a run
 * holding a half-filled roster, and every later poll would deduplicate against
 * it. The account stays due, so the next scan looks again rather than waiting
 * out a quiet player's interval while their game starts. The wait is bounded by
 * {@link ROSTER_FILL_SECONDS}, so a roster that stays short cannot hold a place
 * in every scan for a whole game.
 */
type PrematchProbe =
  | { kind: "game"; ref: ScoutPrematchGameRef }
  | { kind: "idle" }
  | { kind: "filling" }
  | { kind: "unreadable" };

async function probeAccount(
  account: PollableRiotAccount,
): Promise<PrematchProbe> {
  const { puuid, region } = account;
  try {
    const spectator = await getActiveGame(puuid, region);
    if (spectator.kind === "unavailable") {
      if (spectator.upstream) {
        spectatorCircuit.recordFailure(
          new Error(`Spectator API upstream error (${spectator.reason})`),
          { source: "spectator-v2", puuid, region },
        );
      } else {
        // Riot answered, just not usably; the API itself is reachable.
        spectatorCircuit.recordSuccess();
      }
      // Unreadable, never idle. An unanswered read says nothing about whether
      // this account is in a game, and calling it idle would drop a live game
      // from the page while reporting the scan complete.
      return { kind: "unreadable" };
    }
    // A 404 is an answer, so the API is reachable.
    spectatorCircuit.recordSuccess();
    if (spectator.kind === "not-in-game") return { kind: "idle" };
    const game = spectator.game;
    if (!(await isPrematchRosterReady(game, puuid))) {
      // Negative during the loading screen, then counts up from zero.
      return {
        kind: game.gameLength < ROSTER_FILL_SECONDS ? "filling" : "idle",
      };
    }
    return {
      kind: "game",
      ref: ScoutPrematchGameRefSchema.parse({
        puuid,
        platform: game.platformId,
        gameId: game.gameId.toString(),
      }),
    };
  } catch (error) {
    // One account's unreadable spectator state must not blind the poll to
    // every other account's live game, but it must not pass for silence
    // either: the scan reports itself incomplete and the next poll re-reads.
    logger.error(`❌ Prematch probe failed for ${puuid}`, error);
    Sentry.captureException(error, {
      tags: { source: "scout-v2-prematch-discovery", puuid },
    });
    return { kind: "unreadable" };
  }
}

/**
 * Discover the live games tracked accounts are in, as a bounded page of game
 * REFERENCES.
 *
 * `selectLiveCheckAccounts` picks the accounts and `LIVE_GAME_CHECKS_PER_SCAN` caps a
 * single run's Riot spend. Every account Riot was asked about is then marked,
 * in one write after the reads. An unreadable one is marked too, so a region
 * that is down cannot hold every place. One the time budget or the open breaker
 * kept from being asked stays due, as does one whose roster may still fill.
 * If the write fails the scan fails with it, and the retry reads the same
 * accounts again.
 *
 * The per-game Workflow ID is the dedup: it survives a process restart, it
 * collapses the same game surfaced through several tracked accounts, and it
 * cannot expire while the game is still live. The games are deduplicated by
 * that same identity before they are returned, so a page counts distinct
 * games rather than account sightings.
 *
 * `complete` folds every way this run saw less than it could have: accounts
 * deferred past the per-run cap, a read the spectator API could not answer,
 * and a page that hit the contract's budget. The caller does the same thing
 * with all three — the next poll covers what is left.
 */
export async function discoverPrematchGames(): Promise<ScoutPrematchScanResult> {
  const accounts = await getPollableRiotAccounts(
    unscopedPrisma,
    getActiveServerIds(),
  );
  const now = new Date();
  const { due, selected: polled } = selectLiveCheckAccounts({
    accounts,
    currentTime: now,
    limit: LIVE_GAME_CHECKS_PER_SCAN,
  });

  const startTime = Date.now();
  const TIME_BUDGET_MS = 60_000;
  const games = new Map<string, ScoutPrematchGameRef>();
  const checked: LeaguePuuid[] = [];
  let sawEveryPolledAccount = true;
  for (const account of polled) {
    if (Date.now() - startTime > TIME_BUDGET_MS) {
      sawEveryPolledAccount = false;
      break;
    }
    if (spectatorCircuit.shouldSkip()) {
      sawEveryPolledAccount = false;
      continue;
    }
    const probe = await probeAccount(account);
    prematchDetectionsTotal.inc({ status: probe.kind });
    if (probe.kind === "filling") continue;
    checked.push(account.puuid);
    if (probe.kind === "unreadable") {
      sawEveryPolledAccount = false;
      continue;
    }
    if (probe.kind === "idle") continue;
    // First sighting wins. The reference's puuid only says which account the
    // spectator read is re-issued through, and every account in the game is
    // equally able to serve it.
    const identity = `${probe.ref.platform}_${probe.ref.gameId}`;
    if (!games.has(identity)) games.set(identity, probe.ref);
  }

  await markLiveChecked(checked, now);

  const discovered = [...games.values()];
  logger.info(
    `🔍 Prematch discovery polled ${polled.length.toString()}/${due.toString()} due account(s) and found ${discovered.length.toString()} live game(s)`,
  );
  return ScoutPrematchScanResultSchema.parse({
    games: discovered.slice(0, SCOUT_PAGE_MAX),
    complete:
      sawEveryPolledAccount &&
      due <= LIVE_GAME_CHECKS_PER_SCAN &&
      discovered.length <= SCOUT_PAGE_MAX,
  });
}

/**
 * The intents a prematch fan-out may drive, out of everything stored for one
 * match.
 *
 * Two narrowings, and both are load-bearing. The PREMATCH prefix is what the
 * per-match fan-out has no reason to apply: both paths key their intents by
 * the same match id — that is what lets a prematch snapshot and the completed
 * match share one scope — so without it a prematch run reprocessed after the
 * game finished would fan out the post-match announcement too, and two
 * Workflows would drive one intent. The state filter is the per-match core's
 * own, and excludes `unknown-delivery` for the reason it names: starting a
 * child on an unobserved send is precisely how a user gets told twice.
 */
export function drivablePrematchIntentKeys(
  matchId: RiotMatchId,
  records: readonly MatchNotificationIntentRecord[],
): NotificationIntentKey[] {
  const prefix = `${prematchDeliveryKeyPrefix(matchId)}:`;
  return records
    .filter(
      (record) =>
        record.intent.key.startsWith(prefix) &&
        DRIVABLE_INTENT_STATES.has(record.intent.state.kind),
    )
    .map((record) => record.intent.key);
}

/**
 * What to start once one game's snapshot stands.
 *
 * The intent keys are READ from the durable rows rather than derived per
 * channel, the same discipline the per-match fan-out follows: a caller that
 * guessed a key per channel would miss intents another producer minted and
 * re-mint keys for intents that already exist.
 *
 * `lakeProjection` is false by construction. `scoutLakeProjectionWorkflow`
 * projects the MatchV5 payload, which does not exist while the game is being
 * played; the snapshot's own lake rows are staged by `archivePrematchSnapshot`
 * and attested by its `lake-staging-prematch` receipt.
 */
export async function planPrematchFanOut(input: {
  riotMatchId: RiotMatchId;
}): Promise<ScoutFanOutResult> {
  const matchId = input.riotMatchId;
  const intents = await listIntentsForMatch(prisma, { matchId });
  return ScoutFanOutResultSchema.parse({
    notificationIntentKeys: drivablePrematchIntentKeys(
      matchId,
      withoutStaleUnsentIntents(intents, new Date()),
    ),
    lakeProjection: false,
  });
}

/**
 * Drop the intents no send could still honour.
 *
 * A prematch intent's freshness deadline is the game's own tracked lifetime,
 * and the domain's `beginSend` refuses any attempt that starts after it. A
 * `pending` or `ready` intent past that deadline therefore has nothing left a
 * notification run could do but refuse three times, so starting one is pure
 * cost — and on a capture replaced hours later it would be a child per
 * channel for a game long over. A `sending` intent is kept whatever its
 * deadline: its run has an unobserved attempt to record, and only a child can
 * record it.
 */
export function withoutStaleUnsentIntents(
  records: readonly MatchNotificationIntentRecord[],
  now: Date,
): MatchNotificationIntentRecord[] {
  return records.filter(
    (record) =>
      (record.intent.state.kind !== "pending" &&
        record.intent.state.kind !== "ready") ||
      new Date(record.intent.freshnessDeadline).getTime() > now.getTime(),
  );
}

/**
 * One game the V2 prematch path captured that may still be live: when it was
 * first archived, how long it counts as tracked, and who was in it.
 *
 * `participantPuuids` is every player the archived spectator snapshot lists,
 * tracked or not. The snapshot does not mark which of them Scout tracks (see
 * `prematch-resume.ts`), and a caller narrowing to one guild intersects with
 * that guild's accounts anyway.
 */
export type LivePrematchGame = {
  readonly riotMatchId: RiotMatchId;
  readonly gameId: string;
  readonly detectedAt: Date;
  readonly expiresAt: Date;
  readonly participantPuuids: readonly string[];
  /** The queue the spectator snapshot reports for the game. */
  readonly queueId: number;
  /** Who is on which champion, for the participants that carry a puuid. */
  readonly participants: readonly {
    readonly puuid: LeaguePuuid;
    readonly championId: number;
  }[];
};

export type LivePrematchCapture = Pick<
  LivePrematchGame,
  "riotMatchId" | "detectedAt" | "expiresAt"
>;

/**
 * The captures still inside their tracked lifetime, newest first.
 *
 * A capture is a `raw-archive-prematch` receipt: the durable fact that V2
 * archived a live game's snapshot, recorded when it did. Its lifetime is
 * `LIVE_GAME_TTL_MS` from that instant, the same horizon a prematch intent's
 * freshness deadline uses. One match
 * holding several receipts counts once, from the earliest.
 */
export function livePrematchCapturesOf(
  receipts: readonly { riotMatchId: RiotMatchId; recordedAt: Date }[],
  now: Date,
): LivePrematchCapture[] {
  const earliest = new Map<string, Date>();
  for (const receipt of receipts) {
    const standing = earliest.get(receipt.riotMatchId);
    if (standing === undefined || receipt.recordedAt < standing) {
      earliest.set(receipt.riotMatchId, receipt.recordedAt);
    }
  }
  return [...earliest]
    .flatMap(([riotMatchId, detectedAt]) => {
      const expiresAt = new Date(detectedAt.getTime() + LIVE_GAME_TTL_MS);
      return expiresAt.getTime() > now.getTime()
        ? [
            {
              riotMatchId: RiotMatchIdSchema.parse(riotMatchId),
              detectedAt,
              expiresAt,
            },
          ]
        : [];
    })
    .toSorted(
      (left, right) => right.detectedAt.getTime() - left.detectedAt.getTime(),
    );
}

/**
 * The capture receipts still inside their tracked lifetime, newest first.
 * Postgres only: callers that need the completed-game check on a lake slot of
 * their own read the captures first and resolve them after.
 */
export async function listLivePrematchCaptures(
  now: Date,
  database: ExtendedPrismaClient = prisma,
): Promise<LivePrematchCapture[]> {
  const receipts = await database.matchProcessingReceipt.findMany({
    where: {
      kind: rawArchiveReceiptKind("prematch"),
      recordedAt: { gt: new Date(now.getTime() - LIVE_GAME_TTL_MS) },
    },
    select: { riotMatchId: true, recordedAt: true },
  });
  return livePrematchCapturesOf(receipts, now);
}

/**
 * Read each capture's archived snapshot for its roster, skipping the games
 * already known to have completed. A receipt whose snapshot cannot be named or
 * read is a broken archive contract, so it throws rather than leaving the game
 * out.
 */
export async function resolveLivePrematchGames(
  captures: readonly LivePrematchCapture[],
  completed: ReadonlySet<string>,
  database: ExtendedPrismaClient = prisma,
): Promise<LivePrematchGame[]> {
  return await Promise.all(
    captures
      .filter((capture) => !completed.has(capture.riotMatchId))
      .map(async (capture) => {
        const descriptor = await storedRawArchiveDescriptor(
          database,
          capture.riotMatchId,
          "prematch",
        );
        if (descriptor === null) {
          throw new Error(
            `A raw-archive-prematch receipt stands for ${capture.riotMatchId}, but no archived snapshot descriptor could be read from it`,
          );
        }
        const snapshot = await readArchivedPrematchSnapshot(
          descriptor,
          capture.riotMatchId,
        );
        const participants = snapshot.participants.flatMap((participant) =>
          participant.puuid === null
            ? []
            : [
                {
                  puuid: LeaguePuuidSchema.parse(participant.puuid),
                  championId: participant.championId,
                },
              ],
        );
        return {
          ...capture,
          gameId: snapshot.gameId.toString(),
          queueId: snapshot.gameQueueConfigId,
          participantPuuids: participants.map(
            (participant) => participant.puuid,
          ),
          participants,
        };
      }),
  );
}

/**
 * The games V2 captured that are still live, read from the durable record V2
 * writes rather than from `ActiveGame`, which only v1 wrote.
 *
 * The capture receipts give identity and timing; the archived snapshot each
 * one attests to gives the roster. `MatchTrackedAccount` cannot: the
 * post-match core writes it once the game is over. A game the caller already
 * knows completed is dropped before its snapshot is read, so a three-hour
 * window of finished games costs one query rather than an object read each.
 */
export async function listLivePrematchGames(
  args: {
    now: Date;
    /** Which of these match ids already completed, per the caller's source. */
    completedMatchIds: (
      riotMatchIds: readonly RiotMatchId[],
    ) => Promise<ReadonlySet<string>>;
  },
  database: ExtendedPrismaClient = prisma,
): Promise<LivePrematchGame[]> {
  const captures = await listLivePrematchCaptures(args.now, database);
  if (captures.length === 0) return [];
  const completed = await args.completedMatchIds(
    captures.map((capture) => capture.riotMatchId),
  );
  return await resolveLivePrematchGames(captures, completed, database);
}
