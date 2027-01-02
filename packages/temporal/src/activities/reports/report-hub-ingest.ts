import {
  ReportRunIngestBatchSchema,
  ReportRunIngestItemSchema,
  type ReportRunIngestItem,
} from "@shepherdjerred/ops-model/reports/report-ingest.ts";
import { resolveMailAddressesForReport } from "#config/mail.ts";
import { createHubTrpcClient, extractTrpcHttpStatus } from "#lib/hub-client.ts";
import { log } from "#observability/log.ts";
import { reportHubIngestTotal } from "#observability/metrics-report.ts";
import {
  reportEyebrow,
  reportSubject,
} from "#shared/reports/report-presentation.ts";
import { renderReportHtml } from "#shared/reports/report-renderer.ts";
import type { ReportEnvelopeV1 } from "#shared/reports/report.ts";
import type { SkippedNotification } from "./report-notification-policy.ts";

export const HUB_REPORT_INGEST_BATCH_LIMIT = 50;
/** Leaves room for the envelope under Hub's 8 MiB tRPC body limit. */
export const HUB_REPORT_INGEST_BATCH_BYTES = 6 * 1024 * 1024;
export const HUB_REPORT_INGEST_TIMEOUT_MS = 10_000;

export type HubReportDeliveryInput =
  | {
      deliveryStatus: "sent";
      messageId: string;
      acceptedAt: string;
    }
  | {
      deliveryStatus: "skipped";
      skipReason: SkippedNotification["reason"];
    };

export type HubIngestFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

export type HubReportIngestDependencies = {
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: HubIngestFetch;
};

function nonEmptyEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const value = env[key]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

export function resolveHubIngestConfig(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): { baseUrl: string; token: string } | undefined {
  const baseUrl =
    nonEmptyEnv(env, "OPS_DASHBOARD_URL") ??
    nonEmptyEnv(env, "ALERT_DASHBOARD_URL");
  const token = nonEmptyEnv(env, "OPS_INGEST_TOKEN");
  if (baseUrl === undefined || token === undefined) {
    return undefined;
  }
  return {
    baseUrl: baseUrl.replace(/\/+$/u, ""),
    token,
  };
}

export function buildHubReportIngestItem(input: {
  report: ReportEnvelopeV1;
  addresses: { sender: string; recipient: string };
  delivery: HubReportDeliveryInput;
}): ReportRunIngestItem {
  const { report, addresses, delivery } = input;
  return ReportRunIngestItemSchema.parse({
    report,
    subject: reportSubject(report),
    eyebrow: reportEyebrow(report.reportType),
    mailboxFrom: addresses.sender,
    mailboxTo: addresses.recipient,
    htmlBody: renderReportHtml(
      delivery.deliveryStatus === "skipped" &&
        delivery.skipReason === "archived"
        ? { ...report, findings: [] }
        : report,
    ),
    ...(delivery.deliveryStatus === "sent"
      ? {
          deliveryStatus: "sent",
          messageId: delivery.messageId,
          acceptedAt: delivery.acceptedAt,
        }
      : {
          deliveryStatus: "skipped",
          skipReason: delivery.skipReason,
        }),
  });
}

/** Splits by count and size. A report over the size limit is sent alone. */
function* ingestBatches(
  items: readonly ReportRunIngestItem[],
): Generator<ReportRunIngestItem[]> {
  let batch: ReportRunIngestItem[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = Buffer.byteLength(JSON.stringify(item));
    if (
      batch.length === HUB_REPORT_INGEST_BATCH_LIMIT ||
      (batch.length > 0 && bytes + size > HUB_REPORT_INGEST_BATCH_BYTES)
    ) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += size;
  }
  if (batch.length > 0) yield batch;
}

export async function pushReportRunsToHub(
  items: readonly ReportRunIngestItem[],
  deps: HubReportIngestDependencies = {},
): Promise<{ pushed: number }> {
  const config = resolveHubIngestConfig(deps.env ?? Bun.env);
  if (config === undefined) {
    reportHubIngestTotal.inc({ outcome: "unconfigured" });
    return { pushed: 0 };
  }
  const fetchImpl: HubIngestFetch =
    deps.fetchImpl ?? ((url, init) => fetch(url, init));
  let lastHttpStatus: number | undefined;
  const readLastHttpStatus = (): number | undefined => lastHttpStatus;
  const hubClient = createHubTrpcClient({
    baseUrl: config.baseUrl,
    token: config.token,
    timeoutMs: HUB_REPORT_INGEST_TIMEOUT_MS,
    fetchImpl: async (target, init) => {
      const url =
        typeof target === "string"
          ? target
          : target instanceof URL
            ? target.toString()
            : target.url;
      const response = await fetchImpl(url, init ?? {});
      lastHttpStatus = response.status;
      return response;
    },
  });
  let pushed = 0;

  for (const chunk of ingestBatches(items)) {
    const batch = ReportRunIngestBatchSchema.parse({ items: chunk });
    lastHttpStatus = undefined;
    try {
      await hubClient.reports.ingestRuns.mutate(batch);
    } catch (error) {
      const status = readLastHttpStatus() ?? extractTrpcHttpStatus(error);
      const detail = error instanceof Error ? error.message.slice(0, 500) : "";
      throw new Error(
        `Hub report ingest HTTP ${String(status ?? "error")}: ${detail}`,
        { cause: error },
      );
    }
    reportHubIngestTotal.inc({ outcome: "succeeded" });
    pushed += batch.items.length;
  }

  return { pushed };
}

export type PushReportRunToHubFn = (input: {
  report: ReportEnvelopeV1;
  addresses: { sender: string; recipient: string };
  delivery: HubReportDeliveryInput;
}) => Promise<{ pushed: number }>;

export async function tryPushReportRunToHub(
  input: {
    report: ReportEnvelopeV1;
    addresses: { sender: string; recipient: string };
    delivery: HubReportDeliveryInput;
  },
  deps: HubReportIngestDependencies = {},
): Promise<{ pushed: number }> {
  try {
    const item = buildHubReportIngestItem(input);
    return await pushReportRunsToHub([item], deps);
  } catch (error: unknown) {
    reportHubIngestTotal.inc({ outcome: "failed" });
    log("warning", "Failed to push report run to Hub", {
      module: "report-hub-ingest",
      reportRunId: input.report.reportRunId,
      reportType: input.report.reportType,
      deliveryStatus: input.delivery.deliveryStatus,
      error,
    });
    return { pushed: 0 };
  }
}

export async function pushSentReportReceiptToHub(
  pushToHub: PushReportRunToHubFn,
  report: ReportEnvelopeV1,
  addresses: { sender: string; recipient: string },
  receipt: { messageId: string; acceptedAt: string },
): Promise<{ pushed: number }> {
  return pushToHub({
    report,
    addresses,
    delivery: {
      deliveryStatus: "sent",
      messageId: receipt.messageId,
      acceptedAt: receipt.acceptedAt,
    },
  });
}

export async function pushSkippedReportNotificationToHub(input: {
  report: ReportEnvelopeV1;
  skipped: SkippedNotification;
  resolveAddresses?: (
    reportType: string,
  ) => Promise<{ recipient: string; sender: string }>;
  readObservation?: (key: string) => Promise<ReportEnvelopeV1 | undefined>;
  pushToHub?: PushReportRunToHubFn;
}): Promise<{ pushed: number }> {
  const resolveAddresses =
    input.resolveAddresses ?? resolveMailAddressesForReport;
  const pushToHub = input.pushToHub ?? tryPushReportRunToHub;
  const archivedReport =
    input.skipped.completedAt === input.report.completedAt
      ? input.report
      : ((await input.readObservation?.(input.skipped.observationKey)) ?? {
          ...input.report,
          completedAt: input.skipped.completedAt,
        });
  const addresses = await resolveAddresses(archivedReport.reportType);
  return pushToHub({
    report: archivedReport,
    addresses,
    delivery: {
      deliveryStatus: "skipped",
      skipReason: input.skipped.reason,
    },
  });
}
