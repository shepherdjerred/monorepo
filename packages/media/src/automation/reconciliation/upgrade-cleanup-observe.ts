import type { MediaAutomationContext } from "#automation/context.ts";
import type { PlexExecution } from "#shared/plex-events/contract.ts";
import {
  UpgradeCleanupPlanSchema,
  UpgradeCleanupPlexInputSchema,
  type ObserveMediaUpgradeCleanupResult,
  type UpgradeCleanupPlexInput,
} from "#shared/acquisition/upgrade-cleanup.ts";
import { findPlexBindingsForMediaIds } from "#infrastructure/plex-binding/store.ts";
import { IntegrationError } from "#integrations/http.ts";

type CleanupScope = {
  libraryKind: "movies" | "tv";
  mediaIds: string[];
  supersededPaths: string[];
};

function resolveCleanupScope(cleanup: {
  manifest: unknown;
  asset: {
    owned: boolean;
    state: string;
    path: string;
    coverage: { mediaId: string; media: { kind: string } }[];
    subtitles: { path: string | null }[];
  };
}): CleanupScope | null {
  if (cleanup.manifest !== null) {
    const parsed = UpgradeCleanupPlanSchema.safeParse(cleanup.manifest);
    if (!parsed.success) return null;
    return {
      libraryKind: parsed.data.libraryKind,
      mediaIds: parsed.data.mediaIds,
      supersededPaths: parsed.data.files.map((file) => file.path),
    };
  }
  const { asset } = cleanup;
  if (!asset.owned || asset.state !== "superseded") return null;
  const kind = asset.coverage[0]?.media.kind;
  if (kind !== "movie" && kind !== "episode") return null;
  const mediaIds = [
    ...new Set(asset.coverage.map((item) => item.mediaId)),
  ].sort();
  if (mediaIds.length === 0) return null;
  return {
    libraryKind: kind === "movie" ? "movies" : "tv",
    mediaIds,
    supersededPaths: [
      asset.path,
      ...asset.subtitles.flatMap((subtitle) =>
        subtitle.path === null ? [] : [subtitle.path],
      ),
    ],
  };
}

/** Verify successor Plex bindings exist and no active session is playing superseded files. */
export async function observeMediaUpgradeCleanup(
  context: MediaAutomationContext,
  raw: UpgradeCleanupPlexInput,
  execution: PlexExecution,
): Promise<ObserveMediaUpgradeCleanupResult> {
  execution.signal.throwIfAborted();
  const input = UpgradeCleanupPlexInputSchema.parse(raw);
  const cleanup = await context.db.upgradeCleanup.findUnique({
    where: { id: input.cleanupId },
    include: {
      asset: {
        include: {
          coverage: { include: { media: { select: { kind: true } } } },
          subtitles: { select: { path: true } },
        },
      },
    },
  });
  if (cleanup === null) return { status: "protected", reason: "scope_changed" };
  if (cleanup.state === "purged") return { status: "complete" };
  if (cleanup.state !== "pending")
    return { status: "protected", reason: "scope_changed" };
  const scope = resolveCleanupScope(cleanup);
  if (scope === null) return { status: "protected", reason: "scope_changed" };
  const sectionType = scope.libraryKind === "movies" ? "movie" : "show";
  const access = await context.plexAccess(sectionType);
  execution.signal.throwIfAborted();
  const bindings = await findPlexBindingsForMediaIds(
    context.db,
    scope.mediaIds,
    access.serverMachineId,
  );
  if (
    bindings.length !== scope.mediaIds.length ||
    bindings.some((binding) => binding.sectionKey !== access.sectionId)
  )
    return { status: "protected", reason: "missing_binding" };
  try {
    const machine = await context.plex.machineIdentifier(execution.signal);
    if (machine !== access.serverMachineId)
      return { status: "protected", reason: "wrong_server" };
    const sessions = await context.plex.activeSessions(execution.signal);
    const supersededPaths = new Set(scope.supersededPaths);
    for (const session of sessions) {
      const parts = session.Media?.flatMap((media) => media.Part) ?? [];
      if (
        parts.some(
          (part) =>
            supersededPaths.has(part.file) ||
            part.file.includes("/.media-control/"),
        )
      )
        return { status: "protected", reason: "reconciliation_required" };
    }
  } catch (error) {
    execution.signal.throwIfAborted();
    if (error instanceof IntegrationError)
      return { status: "protected", reason: "inaccessible" };
    throw error;
  }
  execution.signal.throwIfAborted();
  return { status: "observed" };
}
