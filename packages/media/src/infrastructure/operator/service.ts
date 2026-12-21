import { MediaError, requireOwner } from "#application/errors.ts";
import type { MediaActor, PlexAuthentication } from "#application/auth.ts";
import type { MovieLifecycleApplicationV4 } from "#application/movie-lifecycle-ports-v4.ts";
import { refreshPlexAccountAccess } from "#application/plex-account-access.ts";
import { type CredentialCipher, tokenHash } from "#application/security.ts";
import type { CreateRequest } from "#shared/contract.ts";
import type { MovieRequestV4 } from "#shared/movie-editions/lifecycle/lifecycle-v4.ts";
import type { SetRuntimeSchema } from "#shared/runtime/contract.ts";
import type { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import type { PrismaRuntimeAdministration } from "#infrastructure/handoff/runtime-admin.ts";
import { PrismaAuthStore } from "#infrastructure/auth-store.ts";
import type { MediaRequestCommands } from "#infrastructure/request-commands.ts";

export function createMediaOperator(
  db: Database,
  ports: {
    ownerAccountId: string;
    cipher: CredentialCipher;
    plex: Pick<PlexAuthentication, "resolveServerAccess" | "refresh">;
    admin: Pick<PrismaRuntimeAdministration, "runtime" | "setRuntime">;
    media: Pick<MediaRequestCommands, "createOperatorRequest"> &
      Pick<
        MovieLifecycleApplicationV4,
        "getMovieEditionContextV4" | "requestMovieEditionV4"
      >;
  },
) {
  const store = new PrismaAuthStore(db);
  async function owner() {
    const actor = await db.mediaUser.findUnique({
      where: { plexAccountId: ports.ownerAccountId },
    });
    if (actor === null)
      throw new MediaError(
        "operator_owner_unavailable",
        "The configured Media owner account is unavailable",
        503,
      );
    requireOwner(actor);
    if (actor.restricted)
      throw new MediaError(
        "requests_restricted",
        "The configured Media owner account is restricted",
        403,
      );
    return actor;
  }

  async function refreshOwnerAccess(actor: MediaActor) {
    const credential = await db.credential.findUnique({
      where: { userId_kind: { userId: actor.id, kind: "plex" } },
      select: { ciphertext: true },
    });
    if (credential === null)
      throw new MediaError(
        "plex_credentials_required",
        "The configured owner has no Plex library credential",
        409,
      );
    const refreshed = await refreshPlexAccountAccess(
      { actor, encryptedCredential: credential.ciphertext },
      {
        store,
        plex: ports.plex,
        cipher: ports.cipher,
        assertActive: () => {
          // HTTP requests have no Temporal activity deadline.
        },
      },
    );
    if (refreshed === null)
      throw new MediaError(
        "plex_library_access_required",
        "The configured owner lacks access to the permitted Plex libraries",
        403,
      );
  }

  return {
    runtime: async () => ports.admin.runtime(await owner()),
    setRuntime: async (
      subject: string,
      key: string,
      input: z.input<typeof SetRuntimeSchema>,
    ) =>
      ports.admin.setRuntime(
        await owner(),
        operatorKey(subject, key),
        input,
        subject,
      ),
    target: async (
      kind: "movie" | "series",
      externalId: number,
      seasonNumber: number | undefined,
    ) => {
      const target = await db.mediaItem.findFirst({
        where:
          seasonNumber === undefined
            ? { kind, tmdbId: externalId }
            : {
                kind: "season",
                seasonNumber,
                parent: { kind, tmdbId: externalId },
              },
        select: {
          id: true,
          title: true,
          availability: true,
          catalogState: true,
        },
      });
      if (target === null)
        throw new MediaError(
          "media_not_found",
          "This target is not in the Media catalog",
          404,
        );
      return target;
    },
    movieEditionContext: async (mediaId: string) => {
      const actor = await owner();
      await refreshOwnerAccess(actor);
      return ports.media.getMovieEditionContextV4(actor, mediaId, actor.id);
    },
    createRequest: async (
      subject: string,
      key: string,
      input: Omit<CreateRequest, "requesterUserId">,
    ) => {
      const actor = await owner();
      return ports.media.createOperatorRequest(
        actor,
        operatorKey(subject, key),
        input,
        {
          subject,
          refreshAccess: () => refreshOwnerAccess(actor),
        },
      );
    },
    createMovieRequest: async (
      subject: string,
      key: string,
      input: Omit<MovieRequestV4, "subjectUserId">,
    ) => {
      const actor = await owner();
      return ports.media.requestMovieEditionV4(
        actor,
        operatorKey(subject, key),
        { ...input, subjectUserId: actor.id },
        {
          beforeNewCommand: () => refreshOwnerAccess(actor),
          operatorSubject: subject,
        },
      );
    },
  };
}

function operatorKey(subject: string, key: string): string {
  return `operator:${tokenHash(`${subject}:${key}`)}`;
}
