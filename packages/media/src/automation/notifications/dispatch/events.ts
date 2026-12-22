import type { Prisma } from "#generated/prisma/client.ts";
import {
  clipText,
  currentRecoveryEpoch,
  dispatchToRecipients,
  formatIssueTarget,
} from "./direct.ts";
import {
  effectivePreference,
  isKindEnabledForPreference,
} from "./preferences.ts";

const ISSUE_CATEGORY_LABELS: Record<string, string> = {
  quality: "video quality issue",
  audio_video_desync: "audio/video sync issue",
  subtitles: "subtitle issue",
  stuck_download: "stuck download",
  wrong_release_or_variant: "wrong release or variant",
  playback: "playback issue",
  other: "issue",
};

const ISSUE_STATE_LABELS: Record<string, string> = {
  open: "Open",
  acknowledged: "Acknowledged",
  triaging: "Triaging",
  resolved: "Resolved",
  wont_fix: "Won't fix",
};

/** Notify library owners when a member reports a playback/media issue. */
export async function dispatchIssueReportedNotification(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    mediaTitle: string;
    reporterName: string;
    category: string;
    description: string;
    seasonNumber: number | null;
    episodeNumber: number | null;
  },
): Promise<void> {
  const owners = await tx.mediaUser.findMany({
    where: { role: "owner", restricted: false },
    include: { notificationPreference: true },
    orderBy: { id: "asc" },
  });
  const target = formatIssueTarget(input);
  const categoryLabel = ISSUE_CATEGORY_LABELS[input.category] ?? input.category;
  await dispatchToRecipients(tx, {
    eventId: input.eventId,
    kind: "issue_reported",
    epoch: await currentRecoveryEpoch(tx),
    recipients: owners,
    rendered: {
      title: `Issue reported for ${target}`,
      body: `${input.reporterName} reported ${categoryLabel}: ${clipText(input.description)}`,
      href: "/manage/issues",
    },
  });
}

/** Notify the issue reporter when an owner updates or resolves their issue. */
export async function dispatchIssueUpdatedNotification(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    kind: "issue_updated" | "issue_resolved";
    actorId: string;
    reporterUserId: string;
    mediaTitle: string;
    seasonNumber: number | null;
    episodeNumber: number | null;
    toState: string;
    ownerNote?: string;
    resolutionSummary?: string;
  },
): Promise<void> {
  if (input.actorId === input.reporterUserId) return;
  const reporter = await tx.mediaUser.findUnique({
    where: { id: input.reporterUserId },
    include: { notificationPreference: true },
  });
  if (reporter === null) return;
  const target = formatIssueTarget(input);
  const stateLabel = ISSUE_STATE_LABELS[input.toState] ?? input.toState;
  const detail = input.resolutionSummary ?? input.ownerNote;
  const body =
    detail === undefined
      ? `Status updated to ${stateLabel}.`
      : `${stateLabel}: ${clipText(detail)}`;
  await dispatchToRecipients(tx, {
    eventId: input.eventId,
    kind: input.kind,
    epoch: await currentRecoveryEpoch(tx),
    recipients: [reporter],
    rendered: {
      title:
        input.kind === "issue_resolved"
          ? `Issue resolved for ${target}`
          : `Issue updated for ${target}`,
      body,
      href: "/issues",
    },
  });
}

/** Notify opt-in owners when a non-owner member submits a new request. */
export async function dispatchNewRequestNotification(
  tx: Prisma.TransactionClient,
  input: {
    actorId: string;
    actorRole: string;
    requestId: string;
    requesterUserId: string;
    mediaId: string;
    mediaTitle: string;
    mediaKind: string;
    epoch: number;
  },
): Promise<void> {
  if (input.actorRole === "owner") return;
  const owners = await tx.mediaUser.findMany({
    where: { role: "owner", restricted: false },
    include: { notificationPreference: true },
    orderBy: { id: "asc" },
  });
  const optedInOwners = owners.filter((owner) =>
    isKindEnabledForPreference(
      "new_request",
      effectivePreference(owner.notificationPreference),
    ),
  );
  if (optedInOwners.length === 0) return;
  const requester = await tx.mediaUser.findUnique({
    where: { id: input.requesterUserId },
    select: { displayName: true },
  });
  const requesterName = requester?.displayName ?? "A library member";
  const event = await tx.applicationEvent.create({
    data: {
      mediaId: input.mediaId,
      actorId: input.actorId,
      kind: "new_request",
      payload: {
        requestId: input.requestId,
        requesterUserId: input.requesterUserId,
        requesterName,
        mediaTitle: input.mediaTitle,
        mediaKind: input.mediaKind,
        recoveryEpoch: input.epoch,
      },
    },
  });
  await dispatchToRecipients(tx, {
    eventId: event.id,
    kind: "new_request",
    epoch: input.epoch,
    recipients: optedInOwners,
    rendered: {
      title: `${requesterName} requested ${input.mediaTitle}`,
      body: "Review request status or pick a release manually.",
      href: `/media/${encodeURIComponent(input.mediaId)}`,
    },
  });
}
