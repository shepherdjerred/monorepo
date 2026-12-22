import type { PlexAuthentication } from "#application/auth.ts";
import type { CredentialCipher } from "#application/security.ts";
import { MediaError } from "#application/errors.ts";
import { refreshPlexAccountAccess } from "#application/plex-account-access.ts";
import type { PlexExecution } from "#shared/plex-events/contract.ts";
import { PrismaAuthStore } from "#infrastructure/auth-store.ts";
import type { Database } from "#infrastructure/database.ts";
import { PrismaPlexAdministration } from "#infrastructure/plex-admin.ts";
import { REQUESTER_ACCESS_MAX_AGE_MS } from "#infrastructure/requester-authorization.ts";

type Sponsor = { userId: string; actorId: string };
type RefreshPorts = {
  db: Database;
  cipher: CredentialCipher;
  loadPlex: (
    execution: PlexExecution,
  ) => Promise<Pick<PlexAuthentication, "resolveServerAccess" | "refresh">>;
  server: { serverUrl: string; serverMachineId: string };
};

// Keep a 60s buffer so a recently verified grant is renewed before hitting the 5-minute ceiling.
function coversInvocation(verifiedAt: Date | null): boolean {
  const verified = verifiedAt?.getTime();
  const now = Date.now();
  return (
    verified !== undefined &&
    verified <= now &&
    verified + REQUESTER_ACCESS_MAX_AGE_MS > now + 60_000
  );
}

/** Renew the exact existing sponsor principals; no session or new profile grant is created. */
export function requesterAccessRefresher(
  db: Database,
  cipher: CredentialCipher,
  loadPlex: (
    execution: PlexExecution,
  ) => Promise<Pick<PlexAuthentication, "resolveServerAccess" | "refresh">>,
  server: { serverUrl: string; serverMachineId: string },
) {
  return async (
    sponsors: readonly Sponsor[],
    execution: PlexExecution,
  ): Promise<void> => {
    const store = new PrismaAuthStore(db);
    const actors = [
      ...new Set(sponsors.map((sponsor) => sponsor.actorId)),
    ].sort();
    for (const userId of actors) {
      execution.signal.throwIfAborted();
      const user = await db.mediaUser.findUniqueOrThrow({
        where: { id: userId },
        include: { plexIdentity: true },
      });
      const mapping = user.plexIdentity;
      if (user.restricted || mapping?.kind !== "account") continue;
      if (coversInvocation(mapping.verifiedAt)) continue;
      const credential = await db.credential.findUnique({
        where: { userId_kind: { userId, kind: "plex" } },
      });
      if (credential === null)
        throw new MediaError(
          "plex_credentials_required",
          "Reconnect this Plex account",
          409,
        );
      // The shared store rereads the account and mapping under its write lock.
      const actor = await refreshPlexAccountAccess(
        { actor: user, encryptedCredential: credential.ciphertext },
        {
          store,
          cipher,
          plex: await loadPlex(execution),
          signal: execution.signal,
        },
      );
      execution.signal.throwIfAborted();
      if (actor !== null) continue;
      await db.plexIdentityMapping.updateMany({
        where: {
          userId,
          kind: "account",
          version: mapping.version,
          verifiedAt: mapping.verifiedAt,
        },
        data: { verifiedAt: null, version: { increment: 1 } },
      });
      throw new MediaError(
        "plex_library_access_required",
        "This account no longer has the configured Plex library access",
        403,
      );
    }
    await refreshManagedProfiles(
      { db, cipher, loadPlex, server },
      sponsors,
      execution,
    );
  };
}

async function refreshManagedProfiles(
  ports: RefreshPorts,
  sponsors: readonly Sponsor[],
  execution: PlexExecution,
) {
  const { db, cipher, loadPlex, server } = ports;
  for (const sponsor of sponsors) {
    if (sponsor.userId === sponsor.actorId) continue;
    execution.signal.throwIfAborted();
    const mapping = await db.plexIdentityMapping.findUnique({
      where: { userId: sponsor.userId },
    });
    if (mapping?.kind !== "managed") continue;
    if (coversInvocation(mapping.verifiedAt)) continue;
    const actor = await db.mediaUser.findUniqueOrThrow({
      where: { id: sponsor.actorId },
    });
    if (actor.restricted)
      throw new MediaError(
        "requests_restricted",
        "This owner cannot authorize profile work",
        403,
      );
    execution.signal.throwIfAborted();
    await new PrismaPlexAdministration(
      db,
      cipher,
      await loadPlex(execution),
      server,
    ).refreshProfileAccess(actor, sponsor.userId, execution.signal);
    execution.signal.throwIfAborted();
  }
}
