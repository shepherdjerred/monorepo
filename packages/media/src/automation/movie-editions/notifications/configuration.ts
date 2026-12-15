import type { MediaAutomationContext } from "#automation/context.ts";
import { networkMovieAccess } from "#automation/editions/access.ts";
import { MediaError } from "#application/errors.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import type { MovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";
import type { PlexBindingFreshness } from "#shared/plex-binding/contract.ts";

export function movieNoticeConfigurationError(error: unknown) {
  return error instanceof MediaError && error.code === "plex_scope_unconfigured"
    ? new PlexBindingProtection("wrong_section")
    : error;
}

export function assertMovieNoticeAccessUnchanged(
  access: MovieChoiceAccess | undefined,
  expected: MovieChoiceAccess,
) {
  if (identityHash(access) !== identityHash(expected))
    throw new PlexBindingProtection("wrong_section");
}

export async function assertPreparedMovieNoticeAccess(
  context: Pick<
    MediaAutomationContext,
    "db" | "serverMachineId" | "permittedSections"
  >,
  prepared:
    | {
        freshness: PlexBindingFreshness;
        access: MovieChoiceAccess;
        payload: { source: { scope: { mediaId: string } } };
      }
    | undefined,
) {
  if (prepared === undefined) return;
  prepared.freshness.assertActive();
  const access = await networkMovieAccess(context, [
    prepared.payload.source.scope.mediaId,
  ]).catch((error: unknown) => {
    prepared.freshness.assertActive();
    throw movieNoticeConfigurationError(error);
  });
  prepared.freshness.assertActive();
  assertMovieNoticeAccessUnchanged(access, prepared.access);
}
