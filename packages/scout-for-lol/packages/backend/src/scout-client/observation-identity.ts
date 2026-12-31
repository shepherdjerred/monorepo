import { z } from "zod";
import type { ScoutClientObservation } from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import { playersLinkedTo } from "#src/database/identity/account.ts";
import { unscopedPrisma } from "#src/database/tenancy/unscoped.ts";
import type { AuthenticatedScoutClient } from "./access/authentication.ts";
import {
  type AttemptCandidate,
  enqueueAliasAttempts,
} from "./alias-attempts/identity-alias-attempts.ts";
import {
  accountRouteFor,
  type IdentityMap,
  isLcuUuid,
  type LcuIdentity,
  lcuIdentitiesIn,
  lcuUnnamedIdentitiesIn,
  lcuUuidsIn,
  learnIdentityAliases,
  translatePayloadIdentities,
} from "./identity-alias.ts";
/**
 * The observation as the server reads it: the observer and every payload
 * identity translated from League-client UUIDs to Riot PUUIDs.
 *
 * Everything that interprets an observation — the quarantine checks, lobby
 * binding, match conversion — reads this copy. The raw observation is what is
 * stored and digested, because it is the evidence and its digest is the
 * client's idempotency key.
 */
export function translateObservation(
  observation: ScoutClientObservation,
  identities: IdentityMap,
): ScoutClientObservation {
  if (identities.size === 0) return observation;
  return {
    ...observation,
    ...(observation.localPuuid === undefined
      ? {}
      : {
          localPuuid:
            identities.get(observation.localPuuid) ?? observation.localPuuid,
        }),
    // Translation only swaps string values, so the copy is still the JSON the
    // boundary schema accepted; re-validating states that rather than casting.
    payload: z
      .json()
      .parse(translatePayloadIdentities(observation.payload, identities)),
  };
}

export function observationUuids(
  observations: readonly ScoutClientObservation[],
): ReadonlySet<string> {
  const uuids = new Set<string>();
  for (const observation of observations) {
    if (observation.localPuuid !== undefined) uuids.add(observation.localPuuid);
    for (const uuid of lcuUuidsIn(observation.payload)) uuids.add(uuid);
  }
  return uuids;
}

/**
 * The observer's Riot ID from the newest profile this device has reported.
 *
 * The client sends its account profile only when it changes, so most batches
 * carry the observer's UUID with no Riot ID beside it. Earlier profiles are
 * stored whatever their disposition — every one was quarantined before
 * aliases existed — which is exactly what lets this resolve them now.
 */
async function storedObserverIdentity(
  deviceId: string,
  lcuUuid: string,
): Promise<LcuIdentity | undefined> {
  const profile = await prisma.scoutClientObservation.findFirst({
    where: {
      deviceId,
      kind: "account_profile",
      OR: [{ localLcuUuid: lcuUuid }, { localPuuid: lcuUuid }],
    },
    orderBy: { capturedAt: "desc" },
    select: { payload: true },
  });
  return profile === null
    ? undefined
    : lcuIdentitiesIn(profile.payload).find(
        (identity) => identity.lcuUuid === lcuUuid,
      );
}

/**
 * Learn an alias for every player this batch identifies in full, and for an
 * observer it names only by UUID.
 */
export async function learnBatchIdentities(
  device: AuthenticatedScoutClient,
  observations: readonly ScoutClientObservation[],
): Promise<void> {
  const observerUuids = new Set(
    observations.flatMap((observation) =>
      observation.localPuuid !== undefined && isLcuUuid(observation.localPuuid)
        ? [observation.localPuuid]
        : [],
    ),
  );
  const owned = await unscopedPrisma.account.findMany({
    where: { player: playersLinkedTo(device.ownerDiscordId) },
    select: { puuid: true },
  });
  const options = {
    learnedFromDeviceId: device.deviceId,
    ownedPuuids: new Set<string>(owned.map((account) => account.puuid)),
    observerUuids,
  };
  const stated = new Set<string>();
  const queued: AttemptCandidate[] = [];
  for (const observation of observations) {
    const identities = lcuIdentitiesIn(observation.payload);
    for (const identity of identities) stated.add(identity.lcuUuid);
    // Only the observer's own identity is resolved inline; it is what decides
    // whether the batch is attributable. Everyone else is queued for the
    // reconciliation drain, so the request makes no account-v1 calls for them.
    const own = identities.filter((named) => observerUuids.has(named.lcuUuid));
    await learnIdentityAliases(own, {
      ...options,
      route: accountRouteFor(observation.platformId),
    });
    for (const identity of [
      ...identities,
      ...lcuUnnamedIdentitiesIn(observation.payload),
    ].filter((other) => !observerUuids.has(other.lcuUuid))) {
      queued.push({
        lcuUuid: identity.lcuUuid,
        gameName: identity.gameName,
        tagLine: identity.tagLine,
        platformId: observation.platformId,
        observationId: observation.observationId,
      });
    }
  }
  await enqueueAliasAttempts(queued, device.deviceId);
  // An observer this batch names only by UUID: use the newest profile the
  // device reported earlier.
  for (const observer of observerUuids) {
    if (stated.has(observer)) continue;
    const identity = await storedObserverIdentity(device.deviceId, observer);
    if (identity !== undefined) {
      await learnIdentityAliases([identity], {
        ...options,
        route: accountRouteFor(undefined),
      });
    }
  }
}

/**
 * The lists a gameflow session names players in. Their entries aren't
 * validated here: a bot carries no PUUID, and whether the session names
 * anyone must not depend on whether every entry is well-formed.
 */
const GameflowRosterSchema = z.object({
  data: z.object({
    gameData: z.object({
      teamOne: z.array(z.unknown()).optional(),
      teamTwo: z.array(z.unknown()).optional(),
      playerChampionSelections: z.array(z.unknown()).optional(),
    }),
  }),
});

/**
 * A gameflow session naming the game's players, which binds a custom or a
 * duel to its game as surely as a lobby does, so it must name its observer
 * too — in its teams or its champion selections, whichever it carries. A bare
 * phase, or a session before anyone is listed, names nobody and is exempt. A
 * live game frame stays exempt: the Live Client API names players by Riot ID
 * only, never by PUUID, so it can't be checked this way.
 */
export function gameflowCarriesRoster(
  observation: ScoutClientObservation,
): boolean {
  if (observation.kind !== "gameflow") return false;
  const roster = GameflowRosterSchema.safeParse(observation.payload);
  if (!roster.success) return false;
  const { teamOne, teamTwo, playerChampionSelections } =
    roster.data.data.gameData;
  return [teamOne, teamTwo, playerChampionSelections].some(
    (players) => players !== undefined && players.length > 0,
  );
}
