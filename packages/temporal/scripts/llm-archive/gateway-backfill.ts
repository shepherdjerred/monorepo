import { GetObjectCommand } from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { z } from "zod";
import { parseArchiveEnvelopeToIndexRow } from "#activities/ops/llm-archive/llm-archive-envelope.ts";
import {
  createS3Sender,
  DOWNLOAD_CONCURRENCY,
  enumerateDateKeys,
  enumerateProviderTargets,
  type LlmArchiveS3Sender,
  listDayArchiveKeys,
  type ProviderTarget,
} from "#activities/ops/llm-archive/llm-archive-s3.ts";
import {
  isLegacyV1Service,
  normalizeLegacyRowForGateway,
} from "./gateway-backfill-normalize.ts";

const ARCHIVE_BUCKET = "llm-archive";
const LEGACY_PREFIX = "llm";
const BATCH_SIZE = 250;
const DEFAULT_GATEWAY_IMPORT_URL =
  "https://llm-gateway.tailnet-1a49.ts.net/admin/v1/traces/import";

const importCounts = z.object({
  received: z.int().nonnegative(),
  inserted_traces: z.int().nonnegative(),
  updated_traces: z.int().nonnegative(),
  inserted_spend_events: z.int().nonnegative(),
  unpriced_rows: z.int().nonnegative(),
});

function parseDate(value: string | undefined, name: string): string {
  if (value === undefined || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new Error(`--${name} requires a UTC date in YYYY-MM-DD format`);
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(`--${name} requires a valid UTC date`);
  }
  return value.replaceAll("-", "/");
}

function parseConcurrency(raw: string | undefined): number {
  if (raw === undefined) return DOWNLOAD_CONCURRENCY;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 128) {
    throw new Error("--concurrency must be an integer between 1 and 128");
  }
  return parsed;
}

async function readRow(
  s3: LlmArchiveS3Sender,
  target: ProviderTarget,
  s3Key: string,
) {
  const object = await s3.send(
    new GetObjectCommand({ Bucket: ARCHIVE_BUCKET, Key: s3Key }),
  );
  if (object.Body === undefined) {
    throw new Error("A listed legacy archive object has no body");
  }

  const compressedBytes = await object.Body.transformToByteArray();
  const row = parseArchiveEnvelopeToIndexRow({
    s3Key,
    compressedBytes,
    fallbackService: target.service,
    fallbackProvider: target.provider,
    logger: (_level, message) => {
      process.stderr.write(`${message}\n`);
    },
  });
  if (row === null) {
    throw new Error(
      `A listed legacy archive object does not contain a valid span: ${s3Key}`,
    );
  }

  return {
    ...normalizeLegacyRowForGateway(row),
    sha256: createHash("sha256").update(compressedBytes).digest("hex"),
  };
}

async function readBatch(
  s3: LlmArchiveS3Sender,
  target: ProviderTarget,
  keys: readonly string[],
  concurrency: number,
) {
  const rows: Awaited<ReturnType<typeof readRow>>[] = [];
  for (let offset = 0; offset < keys.length; offset += concurrency) {
    const chunk = keys.slice(offset, offset + concurrency);
    rows.push(
      ...(await Promise.all(chunk.map((key) => readRow(s3, target, key)))),
    );
  }
  return rows;
}

async function postBatch(
  importUrl: string,
  token: string,
  rows: Awaited<ReturnType<typeof readBatch>>,
) {
  const response = await fetch(importUrl, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ archiveBucket: ARCHIVE_BUCKET, rows }),
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const detailText = await response.text();
    const detail = detailText.slice(0, 400);
    throw new Error(
      `Gateway trace import returned HTTP ${String(response.status)}: ${detail}`,
    );
  }
  const counts = importCounts.parse(await response.json());
  if (counts.received !== rows.length) {
    throw new Error(
      "Gateway acknowledged a different number of legacy rows than it received",
    );
  }
  return counts;
}

const { values } = parseArgs({
  options: {
    from: { type: "string" },
    through: { type: "string" },
    service: { type: "string" },
    concurrency: { type: "string" },
    apply: { type: "boolean" },
    help: { type: "boolean" },
  },
});
if (values.help === true) {
  process.stdout.write(
    "gateway-backfill --from YYYY-MM-DD --through YYYY-MM-DD [--service NAME] [--concurrency N] [--apply]\n",
  );
  process.exit(0);
}

const from = parseDate(values.from, "from");
const through = parseDate(values.through, "through");
if (from > through) {
  throw new Error("--from must be on or before --through");
}
const concurrency = parseConcurrency(values.concurrency);
const serviceFilter = values.service?.trim();
const apply = values.apply === true;
const rawImportUrl = Bun.env["LLM_GATEWAY_IMPORT_URL"]?.trim();
const importUrl =
  rawImportUrl !== undefined && rawImportUrl !== ""
    ? rawImportUrl
    : DEFAULT_GATEWAY_IMPORT_URL;
const token = apply ? Bun.env["LLM_GATEWAY_ADMIN_TOKEN"]?.trim() : undefined;
if (apply && (token === undefined || token === "")) {
  throw new Error("LLM_GATEWAY_ADMIN_TOKEN is required for --apply");
}

type BackfillTotals = {
  sourceRows: number;
  insertedTraces: number;
  updatedTraces: number;
  insertedSpendEvents: number;
  unpricedRows: number;
};

async function processTargetDay(options: {
  s3: LlmArchiveS3Sender;
  target: ProviderTarget;
  day: string;
  importUrl: string;
  token: string | undefined;
  concurrency: number;
  totals: BackfillTotals;
  manifest: ReturnType<typeof createHash>;
}) {
  let startAfterKey: string | undefined;
  for (;;) {
    const page = await listDayArchiveKeys({
      s3: options.s3,
      bucket: ARCHIVE_BUCKET,
      dayPrefix: `${options.target.watermarkPrefix}/${options.day}/`,
      limit: BATCH_SIZE,
      startAfterKey,
    });
    const rows = await readBatch(
      options.s3,
      options.target,
      page.keys,
      options.concurrency,
    );
    for (const row of rows) {
      options.manifest.update(row.s3Key).update("\0").update(row.sha256);
    }
    options.totals.sourceRows += rows.length;
    if (options.token !== undefined && rows.length > 0) {
      const counts = await postBatch(options.importUrl, options.token, rows);
      options.totals.insertedTraces += counts.inserted_traces;
      options.totals.updatedTraces += counts.updated_traces;
      options.totals.insertedSpendEvents += counts.inserted_spend_events;
      options.totals.unpricedRows += counts.unpriced_rows;
    }
    if (page.dayCompleted) break;
    const lastKey = page.keys.at(-1);
    if (lastKey === undefined || lastKey === startAfterKey) {
      throw new Error("Legacy archive enumeration stopped advancing");
    }
    startAfterKey = lastKey;
  }
}

const s3 = createS3Sender(Bun.env);
const totals: BackfillTotals = {
  sourceRows: 0,
  insertedTraces: 0,
  updatedTraces: 0,
  insertedSpendEvents: 0,
  unpricedRows: 0,
};
const manifest = createHash("sha256");
for (const target of await enumerateProviderTargets(
  s3,
  ARCHIVE_BUCKET,
  LEGACY_PREFIX,
)) {
  if (!isLegacyV1Service(target.service)) continue;
  if (
    serviceFilter !== undefined &&
    serviceFilter !== "" &&
    target.service !== serviceFilter
  ) {
    continue;
  }
  const days = await enumerateDateKeys(
    s3,
    ARCHIVE_BUCKET,
    target.watermarkPrefix,
    from,
  );
  for (const day of days) {
    if (day > through) break;
    await processTargetDay({
      s3,
      target,
      day,
      importUrl,
      token,
      concurrency,
      totals,
      manifest,
    });
  }
}
process.stdout.write(
  `${JSON.stringify({
    mode: apply ? "apply" : "dry-run",
    from: values.from,
    through: values.through,
    service: serviceFilter ?? null,
    ...totals,
    unpricedRows: token === undefined ? null : totals.unpricedRows,
    manifestSha256: manifest.digest("hex"),
  })}\n`,
);
