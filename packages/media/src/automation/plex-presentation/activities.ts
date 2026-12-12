import type { MediaAutomationContext } from "#automation/context.ts";
import { assetStore } from "#infrastructure/plex-presentation/assets.ts";
import { IntegrationError } from "#integrations/http.ts";
import { chartTitles } from "#integrations/plex-presentation/charts.ts";
import { PresentationClient } from "#integrations/plex-presentation/client.ts";
import type { PlexPresentationReport } from "#shared/plex-presentation/contract.ts";
import { compareCollections, type Section } from "./collections.ts";
import { reconcilePoster } from "./posters.ts";
import type { PresentationExecution } from "./ownership.ts";

type Context = Pick<
  MediaAutomationContext,
  "plex" | "tmdb" | "db" | "permittedSections"
>;

/** Comparison never receives a write capability. Only the scheduled production
 * execution may synchronize, after Kometa has been retired and drained. */
export function presentationActivities(
  context: Context,
  bootstrap: {
    PLEX_SERVER_URL: string;
    PLEX_SERVER_TOKEN: string;
    PLEX_SERVER_MACHINE_ID: string;
  },
  requireOwnership: (execution: PresentationExecution) => Promise<void>,
) {
  const serverMachineId = bootstrap.PLEX_SERVER_MACHINE_ID;
  const client = new PresentationClient({
    baseUrl: bootstrap.PLEX_SERVER_URL,
    token: bootstrap.PLEX_SERVER_TOKEN,
    clientIdentifier: "media-presentation-" + serverMachineId,
  });
  async function reconcile(
    signal: AbortSignal,
    progress: () => void,
    execution?: PresentationExecution,
  ): Promise<PlexPresentationReport> {
    const { plex, tmdb } = context;
    if ((await plex.machineIdentifier(signal)) !== serverMachineId)
      throw new IntegrationError("plex", "unsupported-target");
    const allowed = await context.permittedSections();
    const sections: Section[] = [
      { serverMachineId, sectionId: allowed.movie, sectionType: "movie" },
      { serverMachineId, sectionId: allowed.series, sectionType: "show" },
    ];
    const live = await plex.sections(signal);
    const report: PlexPresentationReport = {
      mode: execution === undefined ? "compare" : "apply",
      collections: [],
      posters: {
        unchanged: 0,
        wouldUpdate: 0,
        updated: 0,
        legacyOverlay: 0,
        manual: 0,
        unavailable: 0,
      },
    };
    const run = {
      signal,
      progress,
      plex,
      client,
      assets: assetStore(context.db),
      ...(execution === undefined
        ? {}
        : {
            authorizeWrite: async () => {
              signal.throwIfAborted();
              const current = await context.permittedSections();
              if (
                allowed.movie !== current.movie ||
                allowed.series !== current.series ||
                (await plex.machineIdentifier(signal)) !== serverMachineId
              )
                throw new IntegrationError("plex", "unsupported-target");
              await requireOwnership(execution);
              signal.throwIfAborted();
            },
          }),
    };
    await run.authorizeWrite?.();
    for (const section of sections) {
      if (
        !live.some(
          (s) => s.key === section.sectionId && s.type === section.sectionType,
        )
      )
        throw new IntegrationError("plex", "unsupported-target");
      const library = await client.library(section, signal);
      report.collections.push(
        ...(await compareCollections(
          {
            ...run,
            titles: (chart) => chartTitles(chart, tmdb, signal),
          },
          section,
          library,
        )),
      );
      for (const entry of library.entries) {
        signal.throwIfAborted();
        progress();
        const outcome = await reconcilePoster(run, section, entry);
        report.posters[outcome]++;
      }
    }
    return report;
  }
  return {
    compareMediaPlexPresentation: (signal: AbortSignal, progress: () => void) =>
      reconcile(signal, progress),
    syncMediaPlexPresentation: (
      signal: AbortSignal,
      progress: () => void,
      execution: PresentationExecution,
    ) => reconcile(signal, progress, execution),
  };
}
