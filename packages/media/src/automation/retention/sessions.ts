import type { PlexBinding } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import type { PlexExecution } from "#shared/plex-events/contract.ts";
import type { BoundMediaCohort } from "./binding.ts";
import { findPlexBindingByRatingKey } from "#infrastructure/plex-binding/store.ts";
import { IntegrationError } from "#integrations/http.ts";

/** Check active Plex sessions directly against bound ratingKeys and file paths. */
export async function observeSessionPlayback(
  context: MediaAutomationContext,
  cohort: Pick<BoundMediaCohort, "access"> & {
    original: readonly {
      binding: Pick<PlexBinding, "ratingKey" | "filePath">;
    }[];
    paths?: readonly string[];
  },
  execution: PlexExecution,
) {
  execution.signal.throwIfAborted();
  const server = cohort.access[0];
  if (server === undefined)
    throw new Error("Retention session scope omitted configured access");
  try {
    const machine = await context.plex.machineIdentifier(execution.signal);
    if (machine !== server.serverMachineId)
      return { active: true, checkedAt: null };
    const sections = await context.plex.sections(execution.signal);
    if (
      cohort.access.some(
        (access) =>
          !sections.some(
            (section) =>
              section.key === access.sectionId &&
              section.type === access.sectionType,
          ),
      )
    )
      return { active: true, checkedAt: null };
    const sessions = await context.plex.activeSessions(execution.signal);
    const checkedAt = new Date().toISOString();
    const keys = new Set(
      cohort.original.map((value) => value.binding.ratingKey),
    );
    const paths = new Set([
      ...(cohort.paths ?? []),
      ...cohort.original.map((value) => value.binding.filePath),
    ]);
    for (const session of sessions) {
      if (keys.has(session.ratingKey)) return { active: true, checkedAt };
      const parts = session.Media?.flatMap((media) => media.Part) ?? [];
      if (
        parts.length === 0 ||
        parts.some(
          (part) =>
            paths.has(part.file) || part.file.includes("/.media-control/"),
        )
      )
        return { active: true, checkedAt };
      const known = await findPlexBindingByRatingKey(
        context.db,
        session.ratingKey,
        server.serverMachineId,
      );
      if (known === null) return { active: true, checkedAt };
    }
    execution.signal.throwIfAborted();
    return { active: false, checkedAt };
  } catch (error) {
    execution.signal.throwIfAborted();
    if (error instanceof IntegrationError)
      return { active: true, checkedAt: null };
    throw error;
  }
}

export async function retentionPlayback(
  ...args: Parameters<typeof observeSessionPlayback>
) {
  const observation = await observeSessionPlayback(...args);
  return observation.active;
}
