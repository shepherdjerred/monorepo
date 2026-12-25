import { setTimeout } from "node:timers/promises";
import type { MediaAutomationContext } from "#automation/context.ts";
import {
  ProviderAdmissionDeferred,
  ProviderIdSchema,
  type ProviderRegistry,
} from "#automation/providers.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import type {
  LinkCheckNetworkActivities,
  LinkFailure,
} from "#shared/loud-failures/links.ts";

export type MediaSchedule = { id: string; paused: boolean };

/** Kometa still arranges Plex, so this one waits on purpose. */
const PAUSED_ON_PURPOSE = new Set(["media-plex-presentation"]);
/** Any working tracker has plenty of these. */
const FAMILIAR = { query: "The Office", kind: "tv" } as const;
const HANDOVER_RECENT_MS = 3_600_000;
/** Longer than one search may hold a tracker. */
const TRACKER_TURN_MS = 330_000;

/** Media spaces its own calls to a tracker. Waiting for a turn is not a fault. */
async function searchInTurn(
  providers: ProviderRegistry,
  id: string,
): Promise<ProviderCandidate[]> {
  const deadline = Date.now() + TRACKER_TURN_MS;
  for (;;) {
    try {
      return await providers.withProvider(
        id,
        (client) => client.search(FAMILIAR),
        { deferLocalPacing: true },
      );
    } catch (error) {
      if (!(error instanceof ProviderAdmissionDeferred)) throw error;
      if (error.retryAt.getTime() > deadline)
        throw new Error(`No turn before ${error.retryAt.toISOString()}`, {
          cause: error,
        });
      await setTimeout(Math.max(0, error.retryAt.getTime() - Date.now()));
    }
  }
}

export async function checkLinks(
  links: Readonly<Record<string, () => Promise<void>>>,
): Promise<LinkFailure[]> {
  const failures = await Promise.all(
    Object.entries(links).map(async ([link, check]) => {
      try {
        await check();
        return [];
      } catch (error) {
        return [
          {
            link,
            message: error instanceof Error ? error.message : "Unknown failure",
          },
        ];
      }
    }),
  );
  return failures.flat();
}

/** Asks everything a request depends on whether it works. Downloads nothing. */
export function createLinkCheckFacet(
  context: Pick<
    MediaAutomationContext,
    "db" | "now" | "plex" | "providers" | "qbittorrent" | "tmdb" | "gates"
  >,
  schedules: () => Promise<MediaSchedule[]>,
): LinkCheckNetworkActivities {
  return {
    async checkMediaNetworkLinks() {
      const providers = await context.db.mediaProvider.findMany({
        // Subtitle sites share this table but cannot search for releases.
        where: { enabled: true, id: { in: ProviderIdSchema.options } },
        select: { id: true },
        orderBy: { id: "asc" },
      });
      return await checkLinks({
        downloads: async () => {
          if (!(await context.gates.acquisition()))
            throw new Error("Downloads are switched off");
          if (providers.length === 0) throw new Error("No tracker is enabled");
        },
        ...Object.fromEntries(
          providers.map(({ id }) => [
            `tracker ${id}`,
            async () => {
              const found = await searchInTurn(context.providers, id);
              if (found.length === 0)
                throw new Error("A search for a familiar title found nothing");
            },
          ]),
        ),
        qBittorrent: async () => {
          await context.qbittorrent.login();
          await context.qbittorrent.version();
        },
        Plex: async () => {
          const sections = await context.plex.sections();
          if (sections.length === 0) throw new Error("It lists no libraries");
        },
        schedules: async () => {
          const all = await schedules();
          const paused = all.filter(
            ({ id, paused: held }) => held && !PAUSED_ON_PURPOSE.has(id),
          );
          if (all.length === 0) throw new Error("None are registered");
          if (paused.length > 0)
            throw new Error(`Paused: ${paused.map(({ id }) => id).join(", ")}`);
        },
        handover: async () => {
          const latest = await context.db.legacyTitle.aggregate({
            where: { state: { not: "handed_over" } },
            _max: { updatedAt: true },
          });
          const at = latest._max.updatedAt;
          const now = context.now?.() ?? new Date();
          if (at !== null && now.getTime() - at.getTime() > HANDOVER_RECENT_MS)
            throw new Error(`Last ran at ${at.toISOString()}`);
        },
      });
    },
  };
}
