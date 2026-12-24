import { ApplicationFailure } from "@temporalio/common";
import type { DiscordGuildId, RawCurrentGameInfo } from "@scout-for-lol/data";
import type { ArtifactDescriptor } from "@scout-for-lol/domain/artifacts/descriptors.ts";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { getGuildAccountConfigs } from "#src/database/player-accounts.ts";
import {
  unscopedPrisma,
  type UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import {
  filterGuildTrackedRoster,
  type GuildTrackedRoster,
} from "#src/database/tenancy/scope.ts";
import { storedRawArchiveDescriptor } from "#src/report-lake/durable-receipts.ts";
import { readArchivedPrematchSnapshot } from "#src/report-lake/receipted-archive.ts";
import { ArchivedObjectUnusableError } from "#src/report-store/s3-raw-source.ts";
import {
  prematchContextFrom,
  trackedAccountConfigs,
  type ScoutPrematchContext,
} from "#src/temporal/prematch/prematch-context.ts";

/**
 * Resuming a prematch capture from what it already archived.
 *
 * The capture has three durable effects — the S3 object, the lake projection
 * and the notification intents — and only the first is gated by a receipt the
 * others can be reconstructed from. A run that archived the snapshot and then
 * died still owes the projection and the intents, and the live spectator
 * endpoint is no help: by the time the retry lands the game may be over, so a
 * live-first capture would report an empty result, complete, and leave its
 * game-scoped Workflow ID sealing the loss.
 *
 * The archived payload is the answer. It is the canonical copy by definition —
 * S3 is the raw store the report lake rebuilds from — so a resumed run can
 * finish every remaining phase from it without Riot being involved at all.
 *
 * ## The roster is NOT in it, and there is nowhere else to read it from
 *
 * The snapshot answers who was in the GAME. It does not answer who the game was
 * ABOUT: its body is the whole spectator payload, all ten participants, with
 * nothing marking which of them Scout tracks. Do not try to recover the tracked
 * set from it — the marking was never written.
 *
 * Nor is it anywhere else at this point in the pipeline, which is why this path
 * derives the roster with `trackedAccountConfigs` instead of reading one.
 * `MatchTrackedAccount` — the table the post-match core's observed resolver
 * reads — is written only by the post-match path, long after a game has ended.
 * The prematch intent rows ARE a durable record of the audience, and they are
 * still no use here: they are written by the very step this module exists to
 * resume, and the case it exists for is a run that archived and then died
 * BEFORE minting them. At the moment the audience is needed, the only durable
 * artifact that exists does not contain it.
 *
 * That is why the derivation must be process- and cache-independent rather than
 * snapshot-backed. The post-match core solved the same problem by pointing a
 * second resolver at its observation; prematch has no observation to point one
 * at, so it makes the one derivation answer the same in every process instead.
 */

/**
 * The snapshot this game already has, if one was ever archived.
 *
 * `null` means nothing was archived, which is the only state in which a live
 * read may be consulted and its answer believed.
 */
export type ScoutGuildPrematchContext = {
  readonly riotMatchId: RiotMatchId;
  readonly gameInfo: RawCurrentGameInfo;
  readonly roster: GuildTrackedRoster;
};

/**
 * Resume an archived prematch snapshot scoped strictly to ONE Discord guild's
 * branded roster (`GuildTrackedRoster`).
 */
export async function resumeGuildArchivedPrematchContext(
  riotMatchId: RiotMatchId,
  guildId: DiscordGuildId,
  database: ExtendedPrismaClient = prisma,
  abortSignal?: AbortSignal,
): Promise<ScoutGuildPrematchContext | null> {
  const descriptor = await storedRawArchiveDescriptor(
    database,
    riotMatchId,
    "prematch",
  );
  if (descriptor === null) return null;

  const gameInfo = await readArchivedPrematchPayload(
    descriptor,
    riotMatchId,
    abortSignal,
  );
  const participants = new Set(
    gameInfo.participants.map((participant) => participant.puuid),
  );
  const allGuildAccounts = await getGuildAccountConfigs(guildId, database);
  return {
    riotMatchId,
    gameInfo,
    roster: filterGuildTrackedRoster(allGuildAccounts, (config) =>
      participants.has(config.league.leagueAccount.puuid),
    ),
  };
}

export async function resumeArchivedPrematchContext(
  riotMatchId: RiotMatchId,
  database: UnscopedPrismaClient = unscopedPrisma,
  abortSignal?: AbortSignal,
  serverId?: DiscordGuildId,
): Promise<ScoutPrematchContext | null> {
  const descriptor = await storedRawArchiveDescriptor(
    database,
    riotMatchId,
    "prematch",
  );
  if (descriptor === null) return null;

  const gameInfo = await readArchivedPrematchPayload(
    descriptor,
    riotMatchId,
    abortSignal,
  );
  return prematchContextFrom(
    gameInfo,
    await trackedAccountConfigs(database, serverId),
    riotMatchId,
  );
}

/**
 * Read one archived spectator snapshot back, verified against its receipt.
 *
 * Two failure classes, and collapsing them is the bug this exists to avoid —
 * the same distinction the spectator boundary draws, on the storage side.
 *
 * An {@link ArchivedObjectUnusableError} is a FACT about what is stored: the
 * object is gone, its bytes do not match the digest that was attested, or they
 * do not parse as a spectator payload. No retry changes any of that, so it
 * terminates the run and the operator sees a snapshot that cannot be resumed.
 *
 * Anything else is a TRANSPORT failure — a SeaweedFS timeout, a 5xx, a dropped
 * connection — and it establishes nothing about whether the object is there.
 * Turning one of those into a terminal failure would permanently strand an
 * archived snapshot without its lake projection or its notifications, because
 * once the game has ended discovery cannot start another execution to try
 * again. So it propagates untouched and the Activity's retry is the wait loop.
 */
async function readArchivedPrematchPayload(
  descriptor: ArtifactDescriptor,
  riotMatchId: RiotMatchId,
  abortSignal?: AbortSignal,
): Promise<RawCurrentGameInfo> {
  try {
    return await readArchivedPrematchSnapshot(
      descriptor,
      riotMatchId,
      abortSignal,
    );
  } catch (error) {
    if (error instanceof ArchivedObjectUnusableError) {
      throw ApplicationFailure.nonRetryable(
        `The archived prematch snapshot for ${riotMatchId} cannot be resumed from: ${error.message}`,
        "MissingArchivedSnapshot",
      );
    }
    throw error;
  }
}
