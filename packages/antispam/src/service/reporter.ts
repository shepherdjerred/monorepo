import { z } from "zod";
import type { VerdictKind } from "@shepherdjerred/antispam/engine/types.ts";
import type { MailboxClientPort } from "@shepherdjerred/antispam/mailbox/client.ts";
import type {
  AbuseReportChannel,
  AbuseReportRecord,
  AntispamRepository,
  VerdictRecord,
} from "@shepherdjerred/antispam/store/repository.ts";
import {
  extractHeaderForensics,
  type HeaderForensics,
} from "./header-forensics.ts";
import {
  buildAbuseIpDbPreview,
  buildEspPreview,
  buildSpamCopPreview,
  type AbuseChannelPreview,
  type AbuseReportingConfig,
  type ChannelPreviewContext,
} from "./reporter-preview.ts";

export const ABUSE_REPORT_CHANNELS = [
  "spamcop",
  "esp_abuse",
  "abuseipdb",
] as const;

export const REPORTABLE_VERDICT_KINDS: ReadonlySet<VerdictKind> = new Set([
  "traditional_spam",
  "phishing",
  "llm_cold_outreach",
]);

export function isVerdictReportable(verdict: VerdictKind): boolean {
  return REPORTABLE_VERDICT_KINDS.has(verdict);
}

export type AbuseReportPreview = {
  readonly verdictId: string;
  readonly reportable: boolean;
  readonly reason: string | null;
  readonly hasRawEml: boolean;
  readonly forensics: HeaderForensics | null;
  readonly channels: readonly AbuseChannelPreview[];
  readonly existingReports: readonly AbuseReportRecord[];
};

const MailSendResponseSchema = z.object({ id: z.string().min(1) });
const AbuseIpDbResponseSchema = z.object({
  data: z
    .object({
      ipAddress: z.string().optional(),
      abuseConfidenceScore: z.number().optional(),
    })
    .optional(),
});

const DEFAULT_ABUSE_FROM = "abuse-reports@sjer.red";

type DispatchChannelParams = {
  readonly verdict: VerdictRecord;
  readonly channel: AbuseReportChannel;
  readonly recipient: string;
  readonly rawBytes: Uint8Array | null;
  readonly forensics: HeaderForensics | null;
};

export class AbuseReporter {
  private readonly repository: AntispamRepository;
  private readonly mailbox: MailboxClientPort;
  private readonly config: AbuseReportingConfig;
  private readonly fetchImpl: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>;

  constructor(deps: {
    readonly repository: AntispamRepository;
    readonly mailbox: MailboxClientPort;
    readonly config?: AbuseReportingConfig | undefined;
  }) {
    this.repository = deps.repository;
    this.mailbox = deps.mailbox;
    this.config = deps.config ?? {};
    this.fetchImpl =
      deps.config?.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  private hasMailSender(): boolean {
    return (
      this.config.mailApiUrl !== undefined &&
      this.config.mailApiToken !== undefined
    );
  }

  private fetchRawBytes(mailboxMessageId: string): Promise<Uint8Array | null> {
    return this.mailbox.getRawMessage === undefined
      ? Promise.resolve(null)
      : this.mailbox.getRawMessage(mailboxMessageId);
  }

  async preview(verdict: VerdictRecord): Promise<AbuseReportPreview> {
    const existingReports = await this.repository.listAbuseReportsForVerdict(
      verdict.id,
    );
    const reportedSet = new Set(
      existingReports.filter((r) => r.status === "sent").map((r) => r.channel),
    );
    if (!isVerdictReportable(verdict.verdict)) {
      return {
        verdictId: verdict.id,
        reportable: false,
        reason: `Verdict "${verdict.verdict}" is outside the abuse reporting allowlist (traditional_spam, phishing, llm_cold_outreach).`,
        hasRawEml: false,
        forensics: null,
        channels: [],
        existingReports,
      };
    }
    const rawBytes = await this.fetchRawBytes(verdict.mailboxMessageId);
    const hasRawEml = rawBytes !== null && rawBytes.byteLength > 0;
    const forensics = hasRawEml
      ? extractHeaderForensics(new TextDecoder().decode(rawBytes))
      : null;
    const ctx: ChannelPreviewContext = {
      hasRawEml,
      mailReady: this.hasMailSender(),
      forensics,
      reportedSet,
      config: this.config,
    };
    return {
      verdictId: verdict.id,
      reportable: true,
      reason: null,
      hasRawEml,
      forensics,
      channels: [
        buildSpamCopPreview(ctx),
        buildEspPreview(ctx),
        buildAbuseIpDbPreview(ctx),
      ],
      existingReports,
    };
  }

  async dispatch(
    verdict: VerdictRecord,
    channels: readonly AbuseReportChannel[],
  ): Promise<readonly AbuseReportRecord[]> {
    if (!isVerdictReportable(verdict.verdict)) {
      throw new Error(
        `Verdict ${verdict.id} (${verdict.verdict}) is not eligible for abuse reporting`,
      );
    }
    const preview = await this.preview(verdict);
    const rawBytes = await this.fetchRawBytes(verdict.mailboxMessageId);
    const results: AbuseReportRecord[] = [];
    for (const channel of channels) {
      const existing = preview.existingReports.find(
        (r) => r.channel === channel && r.status === "sent",
      );
      if (existing !== undefined) {
        results.push(existing);
        continue;
      }
      const ch = preview.channels.find((entry) => entry.channel === channel);
      if (ch === undefined || !ch.eligible) {
        throw new Error(
          `Channel ${channel} is not eligible: ${ch?.reason ?? "unknown"}`,
        );
      }
      results.push(
        await this.dispatchSingleChannel({
          verdict,
          channel,
          recipient: ch.recipient ?? "",
          rawBytes,
          forensics: preview.forensics,
        }),
      );
    }
    return results;
  }

  private async dispatchSingleChannel(
    params: DispatchChannelParams,
  ): Promise<AbuseReportRecord> {
    try {
      const externalId =
        params.channel === "abuseipdb"
          ? await this.sendAbuseIpDb(params.verdict, params.recipient)
          : await this.sendEmailReport({
              ...params,
              channel: params.channel,
            });
      return await this.repository.recordAbuseReport({
        verdictId: params.verdict.id,
        mailboxMessageId: params.verdict.mailboxMessageId,
        accountId: params.verdict.accountId,
        channel: params.channel,
        recipient: params.recipient,
        status: "sent",
        externalId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return await this.repository.recordAbuseReport({
        verdictId: params.verdict.id,
        mailboxMessageId: params.verdict.mailboxMessageId,
        accountId: params.verdict.accountId,
        channel: params.channel,
        recipient: params.recipient,
        status: "failed",
        error: message,
      });
    }
  }

  private async sendEmailReport(
    params: Omit<DispatchChannelParams, "channel"> & {
      readonly channel: "spamcop" | "esp_abuse";
    },
  ): Promise<string> {
    if (
      params.rawBytes === null ||
      this.config.mailApiUrl === undefined ||
      this.config.mailApiToken === undefined
    ) {
      throw new Error("Missing raw email bytes or outbound mail configuration");
    }

    const base64 = Buffer.from(params.rawBytes).toString("base64");
    const subject =
      params.channel === "spamcop"
        ? `Spam report: ${params.verdict.subject}`
        : `Abuse report (${params.verdict.verdict}): ${params.verdict.subject}`;
    const plainBody = [
      `Automated spam abuse report for unsolicited message classified as ${params.verdict.verdict}.`,
      `From: ${params.verdict.fromAddress}`,
      `Subject: ${params.verdict.subject}`,
      ...(params.forensics?.originatingIp === null ||
      params.forensics?.originatingIp === undefined
        ? []
        : [`Originating IP: ${params.forensics.originatingIp}`]),
      "",
      "The complete original RFC 5322 message with full headers is attached.",
    ].join("\n");

    const baseUrl = this.config.mailApiUrl.replace(/\/+$/u, "");
    const response = await this.fetchImpl(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.config.mailApiToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: this.config.mailFromAddress ?? DEFAULT_ABUSE_FROM,
        to: [params.recipient],
        subject,
        plainBody,
        idempotencyKey: `antispam-abuse:${params.verdict.id}:${params.channel}`,
        attachments: [
          {
            filename: "spam-report.eml",
            contentType: "message/rfc822",
            contentBase64: base64,
          },
        ],
      }),
    });
    if (!response.ok) {
      throw new Error(
        `Mail API /v1/messages failed with HTTP ${String(response.status)}`,
      );
    }
    const parsed = MailSendResponseSchema.parse(await response.json());
    return parsed.id;
  }

  private async sendAbuseIpDb(
    verdict: VerdictRecord,
    ip: string,
  ): Promise<string> {
    if (this.config.abuseIpDbApiKey === undefined) {
      throw new Error("ABUSEIPDB_API_KEY not configured");
    }
    const comment =
      `Unsolicited ${verdict.verdict} email from ${verdict.fromAddress} (subject: ${verdict.subject})`.slice(
        0,
        1024,
      );
    const body = new URLSearchParams({ ip, categories: "11", comment });
    const response = await this.fetchImpl(
      "https://api.abuseipdb.com/api/v2/report",
      {
        method: "POST",
        headers: {
          Key: this.config.abuseIpDbApiKey,
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      },
    );
    if (!response.ok) {
      throw new Error(
        `AbuseIPDB report failed with HTTP ${String(response.status)}`,
      );
    }
    const parsed = AbuseIpDbResponseSchema.safeParse(await response.json());
    return parsed.success
      ? `abuseipdb:${parsed.data.data?.ipAddress ?? ip}`
      : `abuseipdb:${ip}`;
  }
}
