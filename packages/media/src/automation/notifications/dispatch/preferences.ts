import type { NotificationPreference } from "#generated/prisma/client.ts";

export type EffectiveNotificationPreference = {
  inAppEnabled: boolean;
  emailEnabled: boolean;
  discordEnabled: boolean;
  upgrades: boolean;
  removalCompleted: boolean;
  subtitlesReady: boolean;
  issues: boolean;
  requestStalled: boolean;
  newRequests: boolean;
};

export const DEFAULT_NOTIFICATION_PREFERENCE: EffectiveNotificationPreference =
  {
    inAppEnabled: true,
    emailEnabled: false,
    discordEnabled: false,
    upgrades: false,
    removalCompleted: false,
    subtitlesReady: true,
    issues: true,
    requestStalled: true,
    newRequests: false,
  };

/** Resolve stored preferences with sensible defaults for users without a row. */
export function effectivePreference(
  preference: Partial<NotificationPreference> | null | undefined,
): EffectiveNotificationPreference {
  if (preference == null) return { ...DEFAULT_NOTIFICATION_PREFERENCE };
  return {
    inAppEnabled:
      preference.inAppEnabled ?? DEFAULT_NOTIFICATION_PREFERENCE.inAppEnabled,
    emailEnabled:
      preference.emailEnabled ?? DEFAULT_NOTIFICATION_PREFERENCE.emailEnabled,
    discordEnabled:
      preference.discordEnabled ??
      DEFAULT_NOTIFICATION_PREFERENCE.discordEnabled,
    upgrades: preference.upgrades ?? DEFAULT_NOTIFICATION_PREFERENCE.upgrades,
    removalCompleted:
      preference.removalCompleted ??
      DEFAULT_NOTIFICATION_PREFERENCE.removalCompleted,
    subtitlesReady:
      preference.subtitlesReady ??
      DEFAULT_NOTIFICATION_PREFERENCE.subtitlesReady,
    issues: preference.issues ?? DEFAULT_NOTIFICATION_PREFERENCE.issues,
    requestStalled:
      preference.requestStalled ??
      DEFAULT_NOTIFICATION_PREFERENCE.requestStalled,
    newRequests:
      preference.newRequests ?? DEFAULT_NOTIFICATION_PREFERENCE.newRequests,
  };
}

/** Whether a notification event kind is enabled under the user's preferences. */
export function isKindEnabledForPreference(
  kind: string,
  preference: EffectiveNotificationPreference,
): boolean {
  switch (kind) {
    case "media_upgraded": {
      return preference.upgrades;
    }
    case "files_quarantined":
    case "files_purged": {
      return preference.removalCompleted;
    }
    case "subtitles_ready": {
      return preference.subtitlesReady;
    }
    case "issue_reported":
    case "issue_updated":
    case "issue_resolved": {
      return preference.issues;
    }
    case "request_stalled": {
      return preference.requestStalled;
    }
    case "new_request": {
      return preference.newRequests;
    }
    default: {
      return true;
    }
  }
}
