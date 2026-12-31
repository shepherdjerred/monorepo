import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import {
  RegionSchema,
  regionToPlatformRoute,
  type RawMatch,
} from "@scout-for-lol/data";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import { prisma } from "#src/database/index.ts";
import { playersLinkedTo } from "#src/database/identity/account.ts";
import { unscopedPrisma } from "#src/database/tenancy/unscoped.ts";
import { storedRawArchiveDescriptor } from "#src/report-lake/durable-receipts.ts";
import { readArchivedCanonicalMatch } from "#src/report-lake/receipted-archive.ts";
import type { AuthenticatedScoutClient } from "#src/scout-client/access/authentication.ts";
import { readSelectedLocalCanonicalMatch } from "#src/scout-client/canonical-match.ts";
import { withRiotIdentities } from "#src/scout-client/identity-alias.ts";
import {
  selectReplayEvidence,
  type QualifiedReplayProvenance,
  type ReplayEvidence,
} from "./evidence-selection.ts";
import {
  parseObservedReplayProvenance,
  replayProvenanceFromMatch,
} from "./provenance.ts";

/** What a replay claims to be, before anything has vouched for it. */
export type ReplayClaimIdentity = {
  readonly gameId: string;
  /** Platform the replay names, when the client could recover it. */
  readonly platformId: string | null;
};

export type ReplayProvenanceResolution =
  | {
      readonly kind: "provenance";
      readonly provenance: QualifiedReplayProvenance;
    }
  | { readonly kind: "aborted"; readonly reason: string }
  | { readonly kind: "pending" };

type AbortedReplayEvidence = {
  readonly platformId: string;
  readonly authority: "archived" | "observed";
  readonly reason: string;
};

type SourceReplayEvidence = {
  readonly evidence: readonly ReplayEvidence[];
  readonly aborted: readonly AbortedReplayEvidence[];
};

type OwnerAccount = {
  readonly puuid: LeaguePuuid;
  readonly region: string;
};

/** The Riot accounts the offering owner has registered with Scout. */
async function ownerAccounts(
  device: AuthenticatedScoutClient,
): Promise<readonly OwnerAccount[]> {
  return unscopedPrisma.account.findMany({
    where: { player: playersLinkedTo(device.ownerDiscordId) },
    select: { puuid: true, region: true },
  });
}

/**
 * Evidence this owner's own devices reported for the game.
 *
 * Scoped to the owner rather than to one device. A device proves nothing its
 * owner has not already proven: an observation is only ACCEPTED when its
 * `localPuuid` is an account registered to the device owner, so narrowing
 * further to the one machine holding the file adds no identity fact. It only
 * stops a second machine, or a reinstall, from handing over a replay its owner
 * is plainly entitled to. Owner is the scope the quota and the advisory lock
 * already use.
 */
async function observedProvenance(
  claim: ReplayClaimIdentity,
  device: AuthenticatedScoutClient,
  accounts: readonly OwnerAccount[],
): Promise<SourceReplayEvidence> {
  const observedMatches = await prisma.scoutClientObservation.findMany({
    where: {
      device: { ownerId: device.ownerId },
      gameId: claim.gameId,
      ...(claim.platformId === null
        ? {}
        : {
            platformId: {
              equals: claim.platformId,
              mode: "insensitive" as const,
            },
          }),
      kind: "post_game",
      disposition: "ACCEPTED",
      localPuuid: { in: accounts.map((account) => account.puuid) },
    },
    select: {
      localPuuid: true,
      leaguePatch: true,
      payload: true,
      platformId: true,
    },
    orderBy: [{ capturedAt: "desc" }, { observationId: "asc" }],
  });
  const evidence: ReplayEvidence[] = [];
  const aborted: AbortedReplayEvidence[] = [];
  for (const observedMatch of observedMatches) {
    if (observedMatch.localPuuid === null || observedMatch.platformId === null)
      continue;
    const outcome = parseObservedReplayProvenance({
      // The stored payload names players by League-client UUID; the observer
      // column already holds the translated Riot PUUID.
      payload: await withRiotIdentities(observedMatch.payload),
      localPuuid: observedMatch.localPuuid,
      leaguePatch: observedMatch.leaguePatch,
      requestedGameId: claim.gameId,
      requestedPlatformId: observedMatch.platformId,
    });
    const platformId = observedMatch.platformId.toUpperCase();
    if (outcome.kind === "provenance") {
      evidence.push({
        platformId,
        authority: "observed",
        provenance: outcome.provenance,
      });
    } else if (outcome.kind === "aborted") {
      aborted.push({
        platformId,
        authority: "observed",
        reason: outcome.reason,
      });
    }
  }
  return { evidence, aborted };
}

/**
 * The archived complete match. An end-of-game record states no game version,
 * which replay provenance needs, so it vouches for no replay.
 */
async function readArchivedMatch(
  riotMatchId: RiotMatchId,
): Promise<RawMatch | null> {
  const descriptor = await storedRawArchiveDescriptor(
    prisma,
    riotMatchId,
    "match",
  );
  if (descriptor === null) return null;
  const record = await readArchivedCanonicalMatch(descriptor, riotMatchId);
  return record.coverage === "complete" ? record.match : null;
}

/**
 * Evidence the server already holds, from Riot or from any paired client.
 *
 * The replay route carries a bare game id, so the platform has to be recovered
 * before a canonical match can be read. The client sends it when it knows it;
 * otherwise the owner's registered regions are the candidate set, bounded by
 * how many accounts one person has.
 */
async function archivedProvenance(
  claim: ReplayClaimIdentity,
  accounts: readonly OwnerAccount[],
): Promise<SourceReplayEvidence> {
  const platforms = new Set<string>();
  if (claim.platformId !== null) {
    platforms.add(claim.platformId.toUpperCase());
  }
  for (const account of claim.platformId === null ? accounts : []) {
    const region = RegionSchema.safeParse(account.region);
    if (region.success) platforms.add(regionToPlatformRoute(region.data));
  }
  const puuids = accounts.map((account) => account.puuid);
  const evidence: ReplayEvidence[] = [];
  const aborted: AbortedReplayEvidence[] = [];
  for (const platform of platforms) {
    const riotMatchId = RiotMatchIdSchema.safeParse(
      `${platform}_${claim.gameId}`,
    );
    if (!riotMatchId.success) continue;
    const archived = await readArchivedMatch(riotMatchId.data);
    const match =
      archived ?? (await readSelectedLocalCanonicalMatch(riotMatchId.data));
    if (match === null) continue;
    const authority = archived === null ? "observed" : "archived";
    const outcome = replayProvenanceFromMatch(match, puuids);
    if (outcome.kind === "provenance") {
      evidence.push({
        platformId: platform,
        authority,
        provenance: outcome.provenance,
      });
    } else if (outcome.kind === "aborted") {
      aborted.push({
        platformId: platform,
        authority,
        reason: outcome.reason,
      });
    }
  }
  return { evidence, aborted };
}

/**
 * Independent client and archive attestations, resolved by qualified identity.
 *
 * A replay is only worth storing when something can attest to the game it
 * claims to be, because that attestation is what `validateReplayContainer`
 * compares the file against. Either side may supply it: this account's own
 * client observations, or a match the server already archived from Riot.
 * Requiring the uploading device to have witnessed the game refuses replays
 * for every game played before that device was paired, which is most of them.
 *
 * `pending` means evidence is absent or ambiguous and remains retryable.
 * `aborted` means the match ended abnormally (`endOfGameResult !== "GameComplete"`)
 * and will never produce a valid replay container.
 */
export async function resolveReplayProvenance(
  claim: ReplayClaimIdentity,
  device: AuthenticatedScoutClient,
): Promise<ReplayProvenanceResolution> {
  const accounts = await ownerAccounts(device);
  const [observed, archived] = await Promise.all([
    observedProvenance(claim, device, accounts),
    archivedProvenance(claim, accounts),
  ]);
  const allEvidence = [...observed.evidence, ...archived.evidence];
  const allAborted = [...observed.aborted, ...archived.aborted];
  const platformFilter = claim.platformId?.toUpperCase() ?? null;
  const matchingAborted = allAborted.filter(
    (entry) => platformFilter === null || entry.platformId === platformFilter,
  );
  const matchingEvidence = allEvidence.filter(
    (entry) => platformFilter === null || entry.platformId === platformFilter,
  );
  const selected = selectReplayEvidence(allEvidence, claim.platformId);
  if (selected !== null) {
    const archivedAborted = matchingAborted.find(
      (entry) =>
        entry.authority === "archived" &&
        entry.platformId === selected.platformId,
    );
    return archivedAborted === undefined
      ? { kind: "provenance", provenance: selected }
      : { kind: "aborted", reason: archivedAborted.reason };
  }
  const candidatePlatforms = new Set([
    ...matchingAborted.map((entry) => entry.platformId),
    ...matchingEvidence.map((entry) => entry.platformId),
  ]);
  const firstAborted = matchingAborted[0];
  return firstAborted !== undefined && candidatePlatforms.size === 1
    ? { kind: "aborted", reason: firstAborted.reason }
    : { kind: "pending" };
}
