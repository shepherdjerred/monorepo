import type { IncomingEmail } from "@shepherdjerred/antispam/engine/types.ts";
import {
  buildExcerptText,
  decodeRfc2047HeaderValue,
  decodeUtf8Bytes,
  getFirstHeader,
  parseHeaderSection,
  splitHeaderAndBody,
  type ParsedHeaders,
} from "./eml-mime.ts";

export const EXCERPT_MAX_CHARS = 4096;

export type EmlMetadata = {
  readonly id: string;
  readonly accountId: string;
  readonly folderPath: string;
  readonly eventSeq?: bigint | undefined;
};

export type ParsedEmlHeadersAndBody = {
  readonly headers: ParsedHeaders;
  readonly bodyText: string;
};

export type EvalGroundTruth = "spam" | "ham";

export type EvalResultItem = {
  readonly groundTruth: EvalGroundTruth;
  readonly predictedSpam: boolean;
};

export type EvalMetrics = {
  readonly total: number;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly trueNegatives: number;
  readonly falseNegatives: number;
  readonly precision: number;
  readonly recall: number;
  readonly falsePositiveRate: number;
  readonly markdownTable: string;
};

/** Parses raw RFC 5322 `.eml` bytes into unfolded lowercase headers and raw body. */
export function parseEmlHeadersAndBody(
  rawBytes: Uint8Array,
): ParsedEmlHeadersAndBody {
  const { headerSection, bodySection } = splitHeaderAndBody(
    decodeUtf8Bytes(rawBytes),
  );
  return { headers: parseHeaderSection(headerSection), bodyText: bodySection };
}

function splitAddressList(raw: string): string[] {
  const results: string[] = [];
  let current = "";
  let inQuotes = false;
  let escaped = false;
  for (const ch of raw) {
    if (escaped) {
      current += ch;
      escaped = false;
    } else if (ch === "\\" && inQuotes) {
      current += ch;
      escaped = true;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === "," && !inQuotes) {
      if (current.trim().length > 0) {
        results.push(current.trim());
      }
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) {
    results.push(current.trim());
  }
  return results;
}

function parseDateToIso(rawDate: string | null): string {
  if (rawDate === null) {
    return new Date(0).toISOString();
  }
  const timestamp = Date.parse(rawDate);
  return Number.isNaN(timestamp)
    ? new Date(0).toISOString()
    : new Date(timestamp).toISOString();
}

function collectXSpamHeadersJson(headers: ParsedHeaders): string | null {
  const xSpam: Record<string, string> = {};
  let count = 0;
  for (const [name, values] of headers.entries()) {
    if (name.startsWith("x-spam-") && values.length > 0) {
      xSpam[name] = values.join("; ");
      count += 1;
    }
  }
  return count > 0 ? JSON.stringify(xSpam) : null;
}

/**
 * Pure helper that parses raw RFC 5322 `.eml` bytes into an `IncomingEmail`,
 * preserving raw Unicode code points for Stage 1 obfuscation detection.
 */
export function parseRawEmlToIncomingEmail(
  rawBytes: Uint8Array,
  meta: EmlMetadata,
): IncomingEmail {
  const { headers, bodyText } = parseEmlHeadersAndBody(rawBytes);
  const rawReplyTo = getFirstHeader(headers, "reply-to");
  const referencesValues = headers.get("references") ?? [];
  const authValues = headers.get("authentication-results") ?? [];
  return {
    id: meta.id,
    accountId: meta.accountId,
    folderPath: meta.folderPath,
    subject: decodeRfc2047HeaderValue(getFirstHeader(headers, "subject") ?? ""),
    fromAddress: decodeRfc2047HeaderValue(
      getFirstHeader(headers, "from") ?? "",
    ),
    toAddresses: (headers.get("to") ?? [])
      .flatMap((value) => splitAddressList(value))
      .map((addr) => decodeRfc2047HeaderValue(addr)),
    receivedAt: parseDateToIso(getFirstHeader(headers, "date")),
    excerptText: buildExcerptText(headers, bodyText, EXCERPT_MAX_CHARS),
    replyTo: rawReplyTo === null ? null : decodeRfc2047HeaderValue(rawReplyTo),
    returnPath: getFirstHeader(headers, "return-path"),
    deliveredTo:
      getFirstHeader(headers, "delivered-to") ??
      getFirstHeader(headers, "x-delivered-to") ??
      getFirstHeader(headers, "x-original-to"),
    inReplyTo: getFirstHeader(headers, "in-reply-to"),
    referencesHeader:
      referencesValues.length > 0 ? referencesValues.join(" ") : null,
    authenticationResults: authValues.length > 0 ? authValues.join("; ") : null,
    listUnsubscribe: getFirstHeader(headers, "list-unsubscribe"),
    listId: getFirstHeader(headers, "list-id"),
    xSpamHeadersJson: collectXSpamHeadersJson(headers),
    contentSha256: new Bun.CryptoHasher("sha256")
      .update(rawBytes)
      .digest("hex"),
    eventSeq: meta.eventSeq ?? 0n,
  };
}

function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

/** Computes confusion-matrix metrics and a Markdown summary table. */
export function computeEvalMetrics(
  results: readonly EvalResultItem[],
): EvalMetrics {
  let truePositives = 0;
  let falsePositives = 0;
  let trueNegatives = 0;
  let falseNegatives = 0;
  for (const item of results) {
    if (item.groundTruth === "spam") {
      if (item.predictedSpam) {
        truePositives += 1;
      } else {
        falseNegatives += 1;
      }
    } else if (item.predictedSpam) {
      falsePositives += 1;
    } else {
      trueNegatives += 1;
    }
  }
  const precision =
    truePositives + falsePositives === 0
      ? 0
      : truePositives / (truePositives + falsePositives);
  const recall =
    truePositives + falseNegatives === 0
      ? 0
      : truePositives / (truePositives + falseNegatives);
  const falsePositiveRate =
    falsePositives + trueNegatives === 0
      ? 0
      : falsePositives / (falsePositives + trueNegatives);
  const markdownTable = [
    "| Metric | Value |",
    "| --- | ---: |",
    `| Total Evaluated | ${String(results.length)} |`,
    `| True Positives (TP) | ${String(truePositives)} |`,
    `| False Positives (FP) | ${String(falsePositives)} |`,
    `| True Negatives (TN) | ${String(trueNegatives)} |`,
    `| False Negatives (FN) | ${String(falseNegatives)} |`,
    `| Precision | ${formatPercent(precision)} |`,
    `| Recall | ${formatPercent(recall)} |`,
    `| False Positive Rate (FPR) | ${formatPercent(falsePositiveRate)} |`,
  ].join("\n");
  return {
    total: results.length,
    truePositives,
    falsePositives,
    trueNegatives,
    falseNegatives,
    precision,
    recall,
    falsePositiveRate,
    markdownTable,
  };
}
