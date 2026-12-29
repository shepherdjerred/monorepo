import type { MediaAutomationContext } from "#automation/context.ts";
import type { SubtitleSearch } from "#domain/subtitle-maintenance/provider.ts";

const NON_QUOTA_SUBTITLE_PROVIDERS = new Set(["subf2m", "zimuku", "assrt"]);

/** Whether resolving a download consumes scarce account quota and cannot be replayed blindly. */
export function consumesAccountQuota(id: string): boolean {
  return !NON_QUOTA_SUBTITLE_PROVIDERS.has(id);
}

/** Whether downloads count toward the provider's configured daily download cap. */
export function tracksDailyDownloadLimit(id: string): boolean {
  return id === "opensubtitles";
}

/** Mirror the real adapters' early exits before touching their shared leases. */
export function subtitleTargetSupport(id: string, input: SubtitleSearch) {
  if (id === "opensubtitles") return "supported";
  const languageMatches =
    id === "subf2m"
      ? input.language === "en"
      : ["zh-Hans", "zh-CN"].includes(input.language);
  if (!languageMatches) return "skip";
  if (
    input.forced === true ||
    (input.hearingImpaired !== undefined && input.hearingImpaired !== "any") ||
    (id === "subf2m" && input.scoreReferenceV1 === undefined)
  )
    return "unsupported-target";
  return "supported";
}

export async function subtitleDownloadCount(
  { db }: Pick<MediaAutomationContext, "db">,
  id: string,
  now: Date,
) {
  return db.applicationEvent.count({
    where: {
      kind: "subtitle_download_requested",
      createdAt: { gte: new Date(now.getTime() - 86_400_000) },
      payload: { path: ["providerId"], equals: id },
    },
  });
}

export type SubtitleDeferral =
  | { admission: "busy"; retryAfterSeconds: number }
  | { admission: "rate-limited" };

/** A failed claim alone cannot distinguish normal pacing from a provider backoff. */
export async function subtitleDeferral(
  context: Pick<MediaAutomationContext, "db">,
  id: string,
  dailyDownloadLimit: number,
): Promise<SubtitleDeferral> {
  const lease = await context.db.providerLease.findUniqueOrThrow({
    where: { providerId: id },
  });
  const provider = await context.db.mediaProvider.findUniqueOrThrow({
    where: { id },
    select: { lastError: true },
  });
  const now = new Date();
  if (
    (provider.lastError === "rate-limited" && lease.nextAllowedAt > now) ||
    (tracksDailyDownloadLimit(id) &&
      (await subtitleDownloadCount(context, id, now)) >= dailyDownloadLimit)
  )
    return { admission: "rate-limited" };
  const retryAt = Math.max(
    lease.nextAllowedAt.getTime(),
    lease.leaseUntil?.getTime() ?? 0,
  );
  return {
    admission: "busy",
    retryAfterSeconds: Math.min(
      3600,
      Math.max(1, Math.ceil((retryAt - now.getTime()) / 1000)),
    ),
  };
}
