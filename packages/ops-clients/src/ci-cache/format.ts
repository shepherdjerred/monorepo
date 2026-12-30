import { z } from "zod";

export const CiCacheEntrySchema = z.looseObject({
  namespace: z.string(),
  protocol: z.string(),
  key: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  sha256Hex: z.string(),
  hasSignatureTag: z.boolean(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  createdAt: z.number().int(),
  lastAccessedAt: z.number().int(),
  hitCount: z.number().int().nonnegative(),
});
export type CiCacheEntry = z.infer<typeof CiCacheEntrySchema>;

export const CiCacheNamespaceSchema = z.looseObject({
  namespace: z.string(),
  protocol: z.string(),
  entries: z.number().int().nonnegative(),
  storedBytes: z.number().int().nonnegative(),
  ttlSeconds: z.number().int().nonnegative(),
  hits24h: z.number().int().nonnegative(),
  misses24h: z.number().int().nonnegative(),
  hitRate24h: z.number(),
  bytesServed24h: z.number().int().nonnegative(),
  evictions24h: z.number().int().nonnegative(),
  lastAccessedAt: z.number().int().nullable(),
});
export type CiCacheNamespace = z.infer<typeof CiCacheNamespaceSchema>;

export const CiCacheWindow24hSchema = z.looseObject({
  hits: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  hitRate: z.number(),
  bytesServed: z.number().int().nonnegative(),
  bytesIngested: z.number().int().nonnegative(),
  puts: z.number().int().nonnegative(),
  evictions: z.number().int().nonnegative(),
});

export const CiCacheSummarySchema = z.looseObject({
  generatedAt: z.number().int(),
  quotaBytes: z.number().int().nonnegative(),
  highWatermarkBytes: z.number().int().nonnegative(),
  lowWatermarkBytes: z.number().int().nonnegative(),
  totalStoredBytes: z.number().int().nonnegative(),
  totalEntries: z.number().int().nonnegative(),
  window24h: CiCacheWindow24hSchema,
  namespaces: z.array(CiCacheNamespaceSchema),
  largestEntries: z.array(CiCacheEntrySchema),
  recentEntries: z.array(CiCacheEntrySchema),
});
export type CiCacheSummary = z.infer<typeof CiCacheSummarySchema>;

export const CiCachePurgeResponseSchema = z.looseObject({
  namespace: z.string(),
  dryRun: z.boolean(),
  batchSize: z.number().int().positive(),
  matchedEntries: z.number().int().nonnegative(),
  matchedBytes: z.number().int().nonnegative(),
  deletedEntries: z.number().int().nonnegative(),
  deletedBytes: z.number().int().nonnegative(),
  remainingEntries: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  sampleKeys: z.array(z.string()),
});
export type CiCachePurgeResponse = z.infer<typeof CiCachePurgeResponseSchema>;

const ApiErrorPayloadSchema = z.looseObject({
  error: z.string().optional(),
});

const BYTE_SCALES: readonly { readonly unit: string; readonly size: number }[] =
  [
    { unit: "TiB", size: 1024 ** 4 },
    { unit: "GiB", size: 1024 ** 3 },
    { unit: "MiB", size: 1024 ** 2 },
    { unit: "KiB", size: 1024 },
  ];

export function formatByteSize(bytes: number): string {
  for (const scale of BYTE_SCALES) {
    if (bytes >= scale.size) {
      return `${(bytes / scale.size).toFixed(1)} ${scale.unit}`;
    }
  }
  return `${String(bytes)} B`;
}

function formatPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatTtl(seconds: number): string {
  if (seconds % 86_400 === 0 && seconds >= 86_400) {
    return `${String(seconds / 86_400)}d`;
  }
  if (seconds % 3600 === 0 && seconds >= 3600) {
    return `${String(seconds / 3600)}h`;
  }
  return `${String(seconds)}s`;
}

function formatUnixSec(epochSec: number | null): string {
  if (epochSec === null) return "never";
  return new Date(epochSec * 1000).toISOString();
}

export async function readCiCacheError(res: Response): Promise<string> {
  const code = String(res.status);
  const rawBody = await res.text().catch(() => "");
  const body = rawBody.trim();
  if (body === "") return `CI Cache API returned ${code}`;
  try {
    const parsed = ApiErrorPayloadSchema.safeParse(JSON.parse(body));
    if (parsed.success && parsed.data.error !== undefined) {
      return `CI Cache API returned ${code}: ${parsed.data.error}`;
    }
  } catch {
    // Plain-text error payload.
  }
  return `CI Cache API returned ${code}: ${body.slice(0, 200)}`;
}

export function renderNamespaceLine(ns: CiCacheNamespace): string {
  return [
    `${ns.namespace} [${ns.protocol}]`,
    `entries=${String(ns.entries)}`,
    `stored=${formatByteSize(ns.storedBytes)}`,
    `ttl=${formatTtl(ns.ttlSeconds)}`,
    `hitRate24h=${formatPct(ns.hitRate24h)} (${String(ns.hits24h)}/${String(ns.hits24h + ns.misses24h)})`,
    `served24h=${formatByteSize(ns.bytesServed24h)}`,
    `evictions24h=${String(ns.evictions24h)}`,
    `lastAccess=${formatUnixSec(ns.lastAccessedAt)}`,
  ].join(" ");
}

export function renderSummaryLines(summary: CiCacheSummary): string[] {
  const quotaPct =
    summary.quotaBytes > 0
      ? formatPct(summary.totalStoredBytes / summary.quotaBytes)
      : "0.0%";
  const w = summary.window24h;
  const lines = [
    `CI Cache (${new Date(summary.generatedAt).toISOString()})`,
    `Storage: ${formatByteSize(summary.totalStoredBytes)} / ${formatByteSize(summary.quotaBytes)} (${quotaPct})  Entries: ${String(summary.totalEntries)}`,
    `Watermarks: high=${formatByteSize(summary.highWatermarkBytes)} low=${formatByteSize(summary.lowWatermarkBytes)}`,
    `24h: hits=${String(w.hits)} misses=${String(w.misses)} hitRate=${formatPct(w.hitRate)} served=${formatByteSize(w.bytesServed)} ingested=${formatByteSize(w.bytesIngested)} puts=${String(w.puts)} evictions=${String(w.evictions)}`,
    `Namespaces (${String(summary.namespaces.length)}):`,
  ];
  for (const ns of summary.namespaces) {
    lines.push(`  ${renderNamespaceLine(ns)}`);
  }
  return lines;
}

export function renderEntryLines(entries: readonly CiCacheEntry[]): string[] {
  if (entries.length === 0) return ["No cache entries matched."];
  return entries.map((entry) => {
    const sig = entry.hasSignatureTag ? " signed" : "";
    const dur =
      entry.durationMs == null ? "" : ` dur=${String(entry.durationMs)}ms`;
    return `${entry.namespace} ${entry.key} [${entry.protocol}] size=${formatByteSize(entry.sizeBytes)} hits=${String(entry.hitCount)} lastAccess=${formatUnixSec(entry.lastAccessedAt)}${dur}${sig}`;
  });
}

export function renderPurgeLines(result: CiCachePurgeResponse): string[] {
  const prefix = result.dryRun ? "[DRY-RUN] " : "";
  const lines = [
    `${prefix}namespace=${result.namespace} batchSize=${String(result.batchSize)} matched=${String(result.matchedEntries)} (${formatByteSize(result.matchedBytes)}) deleted=${String(result.deletedEntries)} (${formatByteSize(result.deletedBytes)}) remaining=${String(result.remainingEntries)} hasMore=${String(result.hasMore)}`,
  ];
  if (result.sampleKeys.length > 0) {
    lines.push(`  sampleKeys=${result.sampleKeys.join(", ")}`);
  }
  if (result.dryRun) {
    lines.push(
      `  Re-run with --execute --confirm-namespace ${result.namespace} to delete up to ${String(result.batchSize)} entries.`,
    );
  }
  return lines;
}
