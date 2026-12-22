import type { z } from "zod";
import type {
  NotificationListSchema,
  OperationListSchema,
} from "#shared/api.ts";
import type { NotificationPreferencesSchema } from "#shared/notifications/preferences.ts";
import type { Persona } from "#testing/fixture-api/personas.ts";
import type { FixtureScenario } from "#testing/fixture-api/scenario.ts";
import { HOUR, MINUTE, ago, fixtureId } from "#testing/fixture-api/support.ts";
import { mediaReference } from "./artwork.ts";
import {
  NOTIFICATION_EVENT_SEEDS,
  type EventSeed,
} from "./notification-seeds.ts";
import { episodeItem, titleItem, titleNamed } from "./titles.ts";

type NotificationList = z.input<typeof NotificationListSchema>;
type Notification = NotificationList[number];
type NotificationEvent = Notification["event"];
type Preferences = z.input<typeof NotificationPreferencesSchema>;
type OperationList = z.input<typeof OperationListSchema>;
type OperationStatus = OperationList[number]["status"];

/** The item an event is about, and how its row refers to it. */
function eventMedia(
  seed: EventSeed,
): Pick<NotificationEvent, "mediaId" | "media"> {
  if (seed.title === null) {
    return { mediaId: null, media: null };
  }
  const title = titleNamed(seed.title);
  const media = mediaReference(
    title,
    seed.episode === undefined
      ? titleItem(title)
      : episodeItem(title, 1, seed.episode),
  );
  return { mediaId: media.id, media };
}

/** One row per delivery, newest event first; an event's rows share its id. */
export function notificationList(
  persona: Persona,
  scenario: FixtureScenario,
): NotificationList {
  const events = scenario === "new-household" ? [] : NOTIFICATION_EVENT_SEEDS;
  return events
    .map((seed, index) => ({ seed, index }))
    .filter(({ seed }) => persona === "owner" || seed.ownerOnly !== true)
    .flatMap(({ seed, index }) => {
      const age = (index * 11 + 2) * HOUR;
      const event = {
        id: fixtureId(20, index + 1),
        ...eventMedia(seed),
        kind: seed.kind,
        ...seed.event,
      };
      return seed.deliveries.map((delivery) => ({ delivery, age, event }));
    })
    .map(({ delivery, age, event }, index) => ({
      id: fixtureId(14, index + 1),
      channel: delivery.channel,
      state: delivery.state,
      version: (index % 3) + 1,
      failureReason: delivery.failureReason ?? null,
      providerStatus: delivery.providerStatus ?? null,
      attempts: delivery.attempts ?? 1,
      acceptedAt: delivery.state === "accepted" ? ago(age) : null,
      readAt: delivery.read === true ? ago(age) : null,
      title: delivery.title ?? null,
      body: delivery.body ?? null,
      href:
        delivery.href ??
        (delivery.channel === "in_app" && event.mediaId !== null
          ? `/media/${encodeURIComponent(event.mediaId)}`
          : null),
      createdAt: ago(age + 3 * MINUTE),
      event,
    }));
}

export function notificationPreferences(persona: Persona): Preferences {
  const owner = persona === "owner";
  return {
    email: owner ? "owner@example.com" : "mei@example.com",
    emailVerified: true,
    discordLinked: owner,
    discordAvailable: true,
    inAppEnabled: true,
    emailEnabled: true,
    discordEnabled: owner,
    upgrades: false,
    removalCompleted: true,
    subtitlesReady: true,
    issues: true,
    requestStalled: true,
    newRequests: owner,
    version: 4,
  };
}

type OperationSeed = readonly [
  kind: string,
  title: string | null,
  status: OperationStatus,
  minutesAgo: number,
];

/** Recent background work, newest first, across every operation status. */
const OPERATIONS: readonly OperationSeed[] = [
  ["maintain_torrent", "Severance", "running", 2],
  ["acquire_subtitles", "Dune: Part Two", "running", 6],
  ["reconcile_media", "Severance", "queued", 9],
  ["import", "Andor", "running", 14],
  ["acquisition", "Arrival", "running", 31],
  ["deliver_notification", null, "completed", 44],
  ["acquisition", "Anora", "failed", 125],
  ["expand_request", "Frieren: Beyond Journey's End", "reconciling", 180],
  ["quarantine", "The Holdovers", "completed", 300],
  ["cleanup_upgrade", "Dune: Part Two", "completed", 420],
  ["import", "Dune: Part Two", "completed", 440],
  ["acquisition", "Dune: Part Two", "completed", 540],
  ["acquire_subtitles", "Parasite", "failed", 660],
  ["restore_media", "Silo", "queued", 840],
  ["reconcile_media", "The Bear", "completed", 1200],
  ["deliver_notification", null, "failed", 1320],
  ["purge", "Moonlight", "completed", 1560],
  ["maintain_torrent", "Ted Lasso", "completed", 1800],
  ["acquisition", "Slow Horses", "reconciling", 1980],
  ["import", "The Last of Us", "running", 2100],
  ["reconcile_media", "Shōgun", "completed", 2400],
  ["prepare_subtitle_replacement", "Spirited Away", "completed", 2820],
  ["rollback", "Blade Runner 2049", "completed", 3120],
  ["plex_exclusion_recover", null, "completed", 3600],
  ["acquisition", "Princess Mononoke", "completed", 4260],
];

export function operationList(): OperationList {
  return OPERATIONS.map(([kind, title, status, minutesAgo], index) => {
    const mediaId = title === null ? null : titleNamed(title).id;
    return {
      id: fixtureId(11, index + 1),
      kind,
      targetId: mediaId,
      mediaId,
      status,
      createdAt: ago((minutesAgo + 12) * MINUTE),
      updatedAt: ago(minutesAgo * MINUTE),
    };
  });
}
