import { ApplicationFailure } from "@temporalio/common";
import { canonicalMatchCreatedAt } from "@scout-for-lol/data";
import {
  admitMatchEvidence,
  admittedDeliveryMode,
} from "#src/evidence/admission.ts";
import type { ArtifactDescriptor } from "@scout-for-lol/domain/artifacts/descriptors.ts";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import type { MatchDeliveryMode } from "@scout-for-lol/domain/match-processing/states.ts";
import type {
  ScoutArchivedArtifact,
  ScoutArchiveResult,
  ScoutMatchObservationInput,
  ScoutMatchObservationResult,
} from "@scout-for-lol/temporal/activity-contracts";
import type { ScoutDurableCommit } from "@scout-for-lol/temporal/pipeline-contracts";
import { prisma } from "#src/database/index.ts";
import { unscopedPrisma } from "#src/database/tenancy/unscoped.ts";
import { createLogger } from "#src/logger.ts";
import {
  getObservation,
  observeMatch,
  promoteObservation,
} from "#src/database/durable/observation-repository.ts";
import type { MatchObservationRecord } from "#src/database/durable/observation-row.ts";
import { recordTrackedAccounts } from "#src/database/durable/tracked-account-repository.ts";
import { trackedAccountRecords } from "#src/durable/match/archive-facts.ts";
import {
  isoInstantFromEpochMs,
  platformRouteOf,
  toIsoInstant,
} from "#src/durable/match/match-identity.ts";
import {
  rawArchiveReceiptKind,
  storedRawArchiveDescriptor,
  type ReceiptRecordOutcome,
} from "#src/report-lake/durable-receipts.ts";
import {
  archiveClientBundleReceipted,
  archiveMatchReceipted,
  type ReceiptedArchiveResult,
} from "#src/report-lake/receipted-archive.ts";
import { readSelectedCanonicalMatch } from "#src/scout-client/canonical-match.ts";
import { durableCommit } from "#src/temporal/match/match-commits.ts";
import {
  resolveScoutMatchContext,
  type ScoutMatchContext,
} from "#src/temporal/match/match-context.ts";

const logger = createLogger("scout-v2-match-archive");

/**
 * The V2 core's capture step and the observation it hangs off.
 *
 * Only the MatchV5 payload is archived here. v1 couples the S3 write to the
 * report lake's staging write because it has nowhere else to put the
 * projection; V2 has `scoutLakeProjectionWorkflow` and `stageLakeProjection`
 * on the lake queue for exactly that, so a slow projection can never sit in
 * front of a live match. The timeline stays with the phases that decide they
 * need it — settlement and progression fetch it conditionally, as they always
 * have — because archiving one unconditionally would spend a Riot read on
 * every match to capture an artifact most of them never use.
 */

/**
 * The descriptor of the match payload this pipeline already archived, read
 * back from its own receipt.
 *
 * The receipt is the hand-off between two Activities that cannot share memory:
 * `raw-archive-match` names the `ArtifactDescriptor`, so the run that commits
 * the observation can stamp the artifact identity the run that archived it
 * reported, rather than reconstructing a key from the layout convention —
 * which would be evidence of nothing. The read is the door's own, so the two
 * cannot disagree about which evidence version names what.
 */
export async function readArchivedMatchArtifact(
  matchId: RiotMatchId,
): Promise<ArtifactDescriptor | null> {
  return await storedRawArchiveDescriptor(prisma, matchId, "match");
}

/**
 * What a receipted door said, in the V2 contracts' vocabulary.
 *
 * The door is shared with v1 and answers `recorded | conflict | failed`,
 * collapsing the repository's first-write and replay answers into `recorded`.
 * That collapse costs nothing here because this path only runs when no
 * `raw-archive-match` receipt exists yet, so a recorded write genuinely is the
 * first one and a conflict genuinely is a racing writer.
 *
 * `failed` throws rather than being reported. v1 can fail open — its receipt
 * is a parity record beside an authoritative pipeline — but a V2 Activity
 * whose attestation did not land would report an artifact nothing can
 * corroborate, and the resumed run that reads the receipts back would then
 * archive again believing nothing had happened. Failing sends the Activity
 * around its retry, and the content-addressed put makes that repeat harmless.
 */
function archiveReceiptCommit(
  outcome: ReceiptRecordOutcome,
  matchId: RiotMatchId,
): ScoutDurableCommit {
  switch (outcome) {
    case "recorded":
      return { outcome: "applied" };
    case "conflict":
      return { outcome: "conflict", reason: "receipt-evidence-mismatch" };
    case "failed":
      throw new Error(
        `Archived ${matchId} but could not record its raw-archive receipt; retrying rather than reporting an unattested artifact`,
      );
  }
}

/**
 * What the receipted door answered for one artifact, as an archived artifact
 * this run can report — or `null` on the dev/test no-bucket path, where
 * nothing was archived and there is no honest claim to record.
 */
function archivedArtifactFrom(
  result: ReceiptedArchiveResult<unknown>,
  matchId: RiotMatchId,
): ScoutArchivedArtifact | null {
  if (result.status === "skipped_no_bucket") return null;
  if (result.status === "already_archived") {
    // A rival writer archived this artifact between the receipt read and the
    // door's own gate. The door answered from the standing receipt without
    // putting, so the canonical object is intact and this run has nothing to
    // attest that is not already attested.
    return alreadyStored(result.artifact);
  }
  return {
    descriptor: result.artifact,
    outcome: "stored",
    receipt: {
      kind: rawArchiveReceiptKind(result.artifact.kind),
      commit: archiveReceiptCommit(result.receipt, matchId),
    },
  };
}

function alreadyStored(descriptor: ArtifactDescriptor): ScoutArchivedArtifact {
  return {
    descriptor,
    outcome: "already-stored",
    receipt: {
      kind: rawArchiveReceiptKind(descriptor.kind),
      commit: { outcome: "already-applied" },
    },
  };
}

async function archiveMatchArtifact(
  riotMatchId: RiotMatchId,
): Promise<ScoutArchivedArtifact | null> {
  const archived = await readArchivedMatchArtifact(riotMatchId);
  if (archived !== null) return alreadyStored(archived);
  const context = await resolveScoutMatchContext(riotMatchId);
  return archivedArtifactFrom(
    await archiveMatchReceipted(context.matchData, [
      ...new Set(
        context.trackedPlayers.map(
          (player) => player.league.leagueAccount.puuid,
        ),
      ),
    ]),
    riotMatchId,
  );
}

/**
 * The Scout Client upload a client-sourced match was converted from — a
 * history bundle, or the end-of-game block a frozen end-of-game record came
 * from — archived beside the match, or `null` for a match whose result is
 * Riot's.
 *
 * Gated by its own receipt rather than the match's, so a run that crashed
 * between the two writes still archives the bundle on its retry.
 */
async function archiveClientBundleArtifact(
  riotMatchId: RiotMatchId,
): Promise<ScoutArchivedArtifact | null> {
  const archived = await storedRawArchiveDescriptor(
    prisma,
    riotMatchId,
    "client_bundle",
  );
  if (archived !== null) return alreadyStored(archived);
  const selected = await prisma.scoutClientCanonicalMatch.findUnique({
    where: { riotMatchId },
    include: { sourceObservation: true },
  });
  if (selected === null) return null;
  const record = await readSelectedCanonicalMatch(riotMatchId);
  if (record === null) return null;
  return archivedArtifactFrom(
    await archiveClientBundleReceipted({
      matchId: riotMatchId,
      payload: selected.sourceObservation.payload,
      gameCreatedAt: new Date(canonicalMatchCreatedAt(record.match)),
      observationId: selected.sourceObservationId,
    }),
    riotMatchId,
  );
}

/**
 * Archive one match's raw payload — and, for a match whose result came from
 * the Scout Client, the client bundle it was converted from — at most once
 * each, and attest to them.
 *
 * The replay gate is the receipt rather than an effect claim, and that is
 * deliberate: the receipt is what names the artifact, so a replay that reads
 * it first reports the first run's descriptor and spends no Riot read and no
 * put at all. The door gates again under its own fence, which is what catches
 * a rival that archived between this read and the put.
 */
export async function archiveMatchArtifacts(input: {
  riotMatchId: RiotMatchId;
}): Promise<ScoutArchiveResult> {
  const match = await archiveMatchArtifact(input.riotMatchId);
  const bundle = await archiveClientBundleArtifact(input.riotMatchId);
  return {
    artifacts: [match, bundle].flatMap((artifact) =>
      artifact === null ? [] : [artifact],
    ),
  };
}

function observationDrift(matchId: RiotMatchId, detail: string): never {
  throw ApplicationFailure.nonRetryable(
    `Cannot reconcile the observation for ${matchId}: ${detail}. Refusing to process the match on facts two producers do not share`,
    "ObservationDrift",
  );
}

/**
 * Reconcile an observation this run could not place as written.
 *
 * `observeMatch` compares everything the observation ASSERTS, so a stored
 * ARCHIVE_ONLY row and this run's FULL one differ and come back as
 * `observation-differs`. That is not drift — it is exactly the
 * archive-only-promotes-at-most-once transition the domain models, and
 * `promoteObservation` is the guarded update that performs it. A capture path
 * observed the match without downstream effects; post-match discovery has now
 * surfaced it as work, and the row moves up to FULL once and never back.
 *
 * The decision is DELEGATED to `promoteObservation` rather than re-derived
 * from the stored policy here, because that repository already mirrors the
 * domain transition and answers every case exactly: an archive-only row that
 * asserts the same facts promotes (`applied`), a row this pipeline already
 * promoted answers `already-applied` — which matters, since a plain Activity
 * retry after a promotion differs from the stored row in nothing but
 * `promotedAt` and would otherwise be read as fresh drift and wedge the
 * match — a row born FULL answers `promotion-target-born-full`, meaning the
 * disagreement is about the facts rather than the policy, and a stored row
 * whose FACTS differ — not merely its policy — answers `observation-differs`.
 *
 * That last comparison is the repository's, decided in the same guarded
 * statement that promotes, using its own claim discipline rather than a
 * second opinion here about which columns count. It has to be one statement:
 * a check here followed by a promotion there would leave a window in which a
 * concurrent `observeMatch` backfills the artifact columns this run read as
 * NULL, and the row would promote carrying an identity this run never agreed
 * with — then settle, attest and advance the cursor over it.
 *
 * A differing row and a row this pipeline does not own both fail the
 * Activity. Continuing from the stored row would let the Workflow attest to a
 * phase and advance the cursor on facts it never checked, suppressing the
 * disagreement permanently instead of surfacing it.
 */
export async function reconcileObservationConflict(
  record: MatchObservationRecord,
  reason: string,
): Promise<ScoutDurableCommit> {
  const matchId = record.matchId;
  if (reason !== "observation-differs") {
    // Ownership conflicts are expected and are the Workflow's to act on: it
    // reads the stored owner and stops before any effect.
    return { outcome: "conflict", reason: "ownership-held-by-another-owner" };
  }
  const stored = await getObservation(prisma, { matchId });
  if (stored === null) {
    observationDrift(matchId, "the match has no observation to reconcile with");
  }
  if (stored.owner.kind !== "temporal-v2") {
    observationDrift(
      matchId,
      `the stored observation belongs to ${stored.owner.kind}, so its policy is not this pipeline's to promote`,
    );
  }
  // A promotion changes the POLICY and nothing else, so it is the right
  // answer only when the policy is the only thing in dispute. The repository
  // compares the facts and promotes in one compare-and-set; promoting on any
  // `observation-differs` would launder real drift — a differing
  // `gameCreatedAt`, or an artifact identity a rival backfilled under this
  // run — into a FULL row that settlement, the receipts and the cursor then
  // proceed over.
  const promoted = durableCommit(
    await promoteObservation(prisma, {
      observation: record,
      promotedAt: toIsoInstant(new Date()),
    }),
  );
  if (promoted.outcome === "conflict") {
    observationDrift(
      matchId,
      promoted.reason === "observation-differs"
        ? "this run disagrees with the stored observation about the match's own facts, not merely its policy"
        : `the stored observation was born FULL (${promoted.reason}), so this run differs from it in more than an archive-only promotion`,
    );
  }
  return promoted;
}

/**
 * v1's source precondition, restored rather than proven equivalent.
 *
 * `ingestDiscoveredMatch` refuses a match whose discovering account is no
 * longer tracked in its region. V2's own check — some tracked account plays
 * on the match's platform — is weaker: a source deregistered between
 * discovery and this commit would leave v1 refusing the match while V2
 * processed it for the remaining tracked participants, or for none. So the
 * v1 condition is checked here, in the one Activity that decides who this
 * match is for, before any downstream effect. Non-retryable because no retry
 * changes which accounts are tracked; the next discovery, if any tracked
 * participant remains, surfaces the match again under that account.
 *
 * The source must also have PLAYED in the match. Discovery guarantees it —
 * the match came from that account's own history — so a source that is
 * tracked but absent from the participants is a broken contract, not a race.
 */
function requireDiscoverySourceTracked(
  context: ScoutMatchContext,
  sourcePuuid: LeaguePuuid,
): void {
  const tracked = context.trackedPlayers.some(
    (player) => player.league.leagueAccount.puuid === sourcePuuid,
  );
  if (tracked) return;
  throw ApplicationFailure.nonRetryable(
    `The account that surfaced ${context.riotMatchId} (${sourcePuuid}) is no longer tracked in it, so the match is not this pipeline's to process on its behalf`,
    "MissingDomainRecord",
  );
}

/**
 * The delivery mode this observation commits, and where it may come from.
 *
 * Only a discovery pass can DECIDE the mode: it is the pass that knows whether
 * it was following live match history or filling a gap, and v1 makes the same
 * call per discovered match. So a discovery-started run carries the mode in
 * and this commit records it.
 *
 * A run started without one is a reconciliation restart, which resumes a match
 * some earlier run already observed. It takes the mode from that standing
 * observation rather than choosing, because choosing is exactly how a silent
 * backfill would come to announce itself on a restart nobody meant as a live
 * discovery. This is resume semantics, not a fallback: the value is read from
 * the durable record of the decision, never invented.
 *
 * Neither available is a broken caller contract — no evidence of the mode
 * exists anywhere — and it fails before any effect rather than guessing. A
 * caller whose input DISAGREES with the stored mode is not handled here at
 * all: the mode is part of the observation claim, so the commit below answers
 * `observation-differs` and the reconciliation refuses it.
 */
async function resolveDeliveryMode(
  input: Pick<ScoutMatchObservationInput, "riotMatchId" | "deliveryMode">,
): Promise<MatchDeliveryMode> {
  if (input.deliveryMode !== undefined) return input.deliveryMode;
  const stored = await getObservation(prisma, { matchId: input.riotMatchId });
  if (stored !== null) return stored.deliveryMode;
  // A child whose own input recorded no mode, for a match nothing has
  // observed. Only one starter produces that: a per-match run begun from a
  // pre-change discovery, whose input was serialized before the field
  // existed and cannot now be changed. Every current starter carries the
  // mode, and a reconciliation restart resumes a match that HAS an
  // observation, so neither reaches here.
  //
  // `live` is not a choice about an unknown. The generation that started
  // those children stamped `live` unconditionally in this very commit, so
  // this reads what that execution already did — the same reasoning the
  // version-1 result migration uses, and the same value the row-level
  // migration backfilled. Refusing instead would kill the child after it had
  // archived and take its parent discovery down with it.
  logger.warn(
    `⚠️  Observing ${input.riotMatchId} with no delivery mode in its input and no standing observation; treating it as a pre-change run, which recorded live unconditionally`,
  );
  return "live";
}

/**
 * Claim the match for the V2 pipeline and record what it saw in it.
 *
 * The observation is the claim `scoutMatchProcessingWorkflow` needs before
 * any downstream effect: it carries the pipeline owner, so two pipelines
 * cannot both decide they are settling this match. A match already owned by
 * v1 comes back as `ownership-held-by-another-owner`, and the result reports
 * the STORED owner rather than the one this run asked for — which is what lets
 * the Workflow stop instead of double-applying v1's effects.
 *
 * Admission supplies FULL or permanent HISTORY_ONLY independently of source.
 * An ARCHIVE_ONLY row under this pipeline's ownership may resolve to either
 * admitted policy through the guarded transition. Historical completion never
 * creates a promotion record or permits live effects.
 */
export async function commitMatchObservation(
  input: Pick<
    ScoutMatchObservationInput,
    "riotMatchId" | "sourcePuuid" | "deliveryMode"
  >,
): Promise<ScoutMatchObservationResult> {
  const context = await resolveScoutMatchContext(input.riotMatchId);
  if (input.sourcePuuid !== undefined) {
    requireDiscoverySourceTracked(context, input.sourcePuuid);
  }
  const deliveryMode = await resolveDeliveryMode(input);
  const policy = await admitMatchEvidence({
    matchId: input.riotMatchId,
    completedAt: context.matchData.info.gameEndTimestamp,
    historical: deliveryMode === "silent-backfill",
  });
  const archived = await readArchivedMatchArtifact(input.riotMatchId);
  const record: MatchObservationRecord = {
    matchId: input.riotMatchId,
    platformRoute: platformRouteOf(input.riotMatchId),
    policy,
    deliveryMode: admittedDeliveryMode(policy, deliveryMode),
    matchDataSource: context.matchDataSource,
    owner: { kind: "temporal-v2" },
    promotion: null,
    gameCreatedAt: isoInstantFromEpochMs(
      canonicalMatchCreatedAt(context.matchData),
    ),
    observedAt: toIsoInstant(new Date()),
    artifacts: {
      match:
        archived === null
          ? null
          : { key: archived.key, digest: archived.digest },
      timeline: null,
    },
  };
  const observed = durableCommit(await observeMatch(prisma, record));
  const commit =
    observed.outcome === "conflict"
      ? await reconcileObservationConflict(record, observed.reason)
      : observed;

  await recordTrackedAccounts(
    prisma,
    await trackedAccountRecords(unscopedPrisma, input.riotMatchId, [
      ...new Set(
        context.trackedPlayers.map(
          (player) => player.league.leagueAccount.puuid,
        ),
      ),
    ]),
  );

  const stored = await getObservation(prisma, { matchId: input.riotMatchId });
  if (stored === null) {
    throw new Error(
      `MatchObservation ${input.riotMatchId} vanished between its commit and its read-back`,
    );
  }
  return {
    commit,
    owner: stored.owner,
    policy: stored.policy,
    deliveryMode: stored.deliveryMode,
    promoted: stored.promotion !== null,
  };
}
