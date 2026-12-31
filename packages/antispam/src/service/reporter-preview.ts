import type { AbuseReportChannel } from "@shepherdjerred/antispam/store/repository.ts";
import type { HeaderForensics } from "./header-forensics.ts";

export type AbuseReportingConfig = {
  readonly spamcopSubmitAddress?: string | undefined;
  readonly abuseIpDbApiKey?: string | undefined;
  readonly mailApiUrl?: string | undefined;
  readonly mailApiToken?: string | undefined;
  readonly mailFromAddress?: string | undefined;
  readonly fetchImpl?:
    | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
    | undefined;
};

export type AbuseChannelPreview = {
  readonly channel: AbuseReportChannel;
  readonly label: string;
  readonly recipient: string | null;
  readonly eligible: boolean;
  readonly alreadyReported: boolean;
  readonly reason: string;
};

export type ChannelPreviewContext = {
  readonly hasRawEml: boolean;
  readonly mailReady: boolean;
  readonly forensics: HeaderForensics | null;
  readonly reportedSet: ReadonlySet<AbuseReportChannel>;
  readonly config: AbuseReportingConfig;
};

function resolveChannelStatus(
  alreadyReported: boolean,
  checks: readonly (readonly [boolean, string])[],
  readyReason: string,
): { readonly eligible: boolean; readonly reason: string } {
  if (alreadyReported) return { eligible: false, reason: "Already reported" };
  for (const [ok, failReason] of checks) {
    if (!ok) return { eligible: false, reason: failReason };
  }
  return { eligible: true, reason: readyReason };
}

export function buildSpamCopPreview(
  ctx: ChannelPreviewContext,
): AbuseChannelPreview {
  const recipient = ctx.config.spamcopSubmitAddress ?? null;
  const alreadyReported = ctx.reportedSet.has("spamcop");
  const status = resolveChannelStatus(
    alreadyReported,
    [
      [ctx.hasRawEml, "Raw .eml not available in S3"],
      [recipient !== null, "SPAMCOP_SUBMIT_ADDRESS not configured"],
      [ctx.mailReady, "Outbound mail client not configured"],
    ],
    "Ready to forward raw .eml to SpamCop",
  );
  return {
    channel: "spamcop",
    label: "SpamCop",
    recipient,
    alreadyReported,
    ...status,
  };
}

export function buildEspPreview(
  ctx: ChannelPreviewContext,
): AbuseChannelPreview {
  const esp = ctx.forensics?.esp ?? null;
  const recipient = esp?.abuseEmail ?? null;
  const alreadyReported = ctx.reportedSet.has("esp_abuse");
  const status = resolveChannelStatus(
    alreadyReported,
    [
      [ctx.hasRawEml, "Raw .eml not available in S3"],
      [recipient !== null, "No known ESP abuse desk detected in headers"],
      [ctx.mailReady, "Outbound mail client not configured"],
    ],
    esp === null ? "" : `Detected ${esp.name} (${esp.matchedBy})`,
  );
  return {
    channel: "esp_abuse",
    label: esp === null ? "ESP Abuse Desk" : `ESP Abuse (${esp.name})`,
    recipient,
    alreadyReported,
    ...status,
  };
}

export function buildAbuseIpDbPreview(
  ctx: ChannelPreviewContext,
): AbuseChannelPreview {
  const originIp = ctx.forensics?.originatingIp ?? null;
  const alreadyReported = ctx.reportedSet.has("abuseipdb");
  const status = resolveChannelStatus(
    alreadyReported,
    [
      [originIp !== null, "No public originating IP found in Received headers"],
      [
        ctx.config.abuseIpDbApiKey !== undefined,
        "ABUSEIPDB_API_KEY not configured",
      ],
    ],
    `Ready to report ${originIp ?? ""} (category 11: Email Spam)`,
  );
  return {
    channel: "abuseipdb",
    label: "AbuseIPDB",
    recipient: originIp,
    alreadyReported,
    ...status,
  };
}
