import type { z } from "zod";
import type { NotificationListSchema } from "#shared/api.ts";
import { fixtureId } from "#testing/fixture-api/support.ts";
import { requestId } from "./requests.ts";

type NotificationEvent = z.input<
  typeof NotificationListSchema
>[number]["event"];

export type DeliverySeed = {
  channel: string;
  state: string;
  providerStatus?: string;
  failureReason?: string;
  attempts?: number;
  read?: boolean;
  title?: string;
  body?: string;
  href?: string;
};

export type EventSeed = {
  kind: string;
  title: string | null;
  episode?: number;
  event?: Partial<NotificationEvent>;
  ownerOnly?: boolean;
  deliveries: readonly DeliverySeed[];
};

const DELETED_TITLE_ID = fixtureId(2, 9999);

/**
 * Realistic notification events covering every channel, delivery state,
 * failure mode, and Wave 5.3 in-app notification type.
 */
export const NOTIFICATION_EVENT_SEEDS: readonly EventSeed[] = [
  {
    kind: "subtitles_ready",
    title: "The Bear",
    deliveries: [
      {
        channel: "in_app",
        state: "accepted",
        title: "The Bear Season 1 has requested subtitles ready (8 episodes)",
        body: "Episodes: E01, E02, E03, E04, E05, E06, E07, E08",
      },
      { channel: "email", state: "accepted", providerStatus: "delivered" },
    ],
  },
  {
    kind: "issue_reported",
    title: "Dune: Part Two",
    ownerOnly: true,
    deliveries: [
      {
        channel: "in_app",
        state: "accepted",
        title: "Issue reported for Dune: Part Two",
        body: "Mei reported subtitle issue: English subtitles are out of sync.",
        href: "/manage/issues",
      },
      { channel: "email", state: "accepted", providerStatus: "delivered" },
    ],
  },
  {
    kind: "issue_resolved",
    title: "Parasite",
    deliveries: [
      {
        channel: "in_app",
        state: "accepted",
        title: "Issue resolved for Parasite",
        body: "Resolved: Replaced sidecar subtitles with synced release.",
        href: "/issues",
      },
    ],
  },
  {
    kind: "request_stalled",
    title: "Anora",
    deliveries: [
      {
        channel: "in_app",
        state: "accepted",
        title: "Anora download is stalled",
        body: "Acquisition stalled (transfer stalled with no download progress). Media is searching for an alternative release, or you can pick one manually.",
      },
    ],
  },
  {
    kind: "issue_updated",
    title: "Severance",
    deliveries: [
      {
        channel: "in_app",
        state: "accepted",
        providerStatus: "viewed",
        read: true,
        title: "Issue updated for Severance",
        body: "Triaging: Checking alternate release audio tracks.",
        href: "/issues",
      },
    ],
  },
  {
    kind: "new_request",
    title: "Arrival",
    ownerOnly: true,
    deliveries: [
      {
        channel: "in_app",
        state: "accepted",
        providerStatus: "viewed",
        read: true,
        title: "Mei requested Arrival",
        body: "Review request status or pick a release manually.",
      },
    ],
  },
  {
    kind: "retention_warning",
    title: "The Expanse",
    deliveries: [
      {
        channel: "in_app",
        state: "pending",
        attempts: 0,
        href: "/library/leaving",
      },
      { channel: "email", state: "accepted", providerStatus: "delivered" },
    ],
  },
  {
    kind: "media_available",
    title: "Dune: Part Two",
    deliveries: [
      {
        channel: "in_app",
        state: "accepted",
        providerStatus: "viewed",
        read: true,
        title: "Dune: Part Two is ready to watch",
      },
      { channel: "email", state: "accepted", providerStatus: "delivered" },
      { channel: "discord", state: "accepted" },
    ],
  },
  {
    kind: "media_upgraded",
    title: "Dune: Part Two",
    deliveries: [{ channel: "discord", state: "accepted" }],
  },
  {
    kind: "interest_check",
    title: "The Bear",
    event: { interestRequestId: requestId(2), interestRevision: 2 },
    deliveries: [{ channel: "email", state: "sending" }],
  },
  {
    kind: "interest_check",
    title: "Slow Horses",
    event: { interestRequestId: requestId(5), interestRevision: 2 },
    deliveries: [
      { channel: "email", state: "accepted", providerStatus: "bounced" },
    ],
  },
  {
    kind: "acquisition_failed",
    title: "Anora",
    deliveries: [
      {
        channel: "email",
        state: "failed",
        failureReason: "provider_rejected",
        attempts: 2,
      },
    ],
  },
  {
    kind: "files_quarantined",
    title: "The Holdovers",
    deliveries: [
      { channel: "email", state: "accepted", providerStatus: "delivered" },
    ],
  },
  {
    kind: "media_available",
    title: null,
    ownerOnly: true,
    deliveries: [{ channel: "discord_shared", state: "accepted" }],
  },
  {
    kind: "files_purged",
    title: "Moonlight",
    deliveries: [
      { channel: "email", state: "accepted", providerStatus: "delivered" },
    ],
  },
  {
    kind: "files_purged",
    title: null,
    event: { mediaId: DELETED_TITLE_ID },
    deliveries: [
      { channel: "email", state: "accepted", providerStatus: "delivered" },
      { channel: "discord", state: "accepted" },
    ],
  },
  {
    kind: "owner_health",
    title: null,
    event: {
      healthReason: "legacy_writer_authority_revoked",
      healthState: "superseded",
    },
    ownerOnly: true,
    deliveries: [
      { channel: "email", state: "accepted", providerStatus: "delivered" },
    ],
  },
  {
    kind: "owner_health",
    title: null,
    event: {
      healthReason: "media_storage_authority_revoked",
      healthState: "superseded",
    },
    ownerOnly: true,
    deliveries: [{ channel: "discord", state: "accepted" }],
  },
  {
    kind: "system_intervention",
    title: "Severance",
    ownerOnly: true,
    deliveries: [{ channel: "email", state: "unknown" }],
  },
  {
    kind: "media_available",
    title: "Shōgun",
    episode: 4,
    deliveries: [
      {
        channel: "email",
        state: "failed",
        failureReason: "authority_changed_before_send",
        attempts: 3,
      },
    ],
  },
  {
    kind: "media_available",
    title: "The Bear",
    episode: 7,
    deliveries: [{ channel: "discord", state: "accepted" }],
  },
  {
    kind: "retention_warning",
    title: "Moonlight",
    deliveries: [
      {
        channel: "in_app",
        state: "accepted",
        providerStatus: "viewed",
        read: true,
      },
      { channel: "email", state: "accepted", providerStatus: "delivered" },
    ],
  },
  {
    kind: "subtitles_ready",
    title: "Spirited Away",
    deliveries: [{ channel: "discord", state: "accepted" }],
  },
  {
    kind: "email_verification",
    title: null,
    deliveries: [
      { channel: "email", state: "accepted", providerStatus: "delivered" },
    ],
  },
];
