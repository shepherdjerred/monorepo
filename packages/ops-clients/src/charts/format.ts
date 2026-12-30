import { z } from "zod";

export const ChartReleaseViewSchema = z.looseObject({
  name: z.string(),
  version: z.string(),
  appVersion: z.string(),
  apiVersion: z.string(),
  description: z.string(),
  urls: z.array(z.string()),
  digest: z.string(),
  created: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  contentFingerprint: z.string().nullable().optional(),
  yanked: z.boolean().optional(),
  yankedAt: z.string().optional(),
  yankReason: z.string().optional(),
});
export type ChartReleaseView = z.infer<typeof ChartReleaseViewSchema>;

export const ChartListResponseSchema = z.record(
  z.string(),
  z.array(ChartReleaseViewSchema),
);

export const ChartSummaryItemSchema = z.looseObject({
  name: z.string(),
  kind: z.enum(["first-party", "upstream"]),
  latestVersion: z.string(),
  latestAppVersion: z.string(),
  description: z.string(),
  releaseCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  latestDigest: z.string(),
  latestContentFingerprint: z.string().nullable().optional(),
  latestCreated: z.string(),
  latestUrl: z.string(),
  releases: z.array(ChartReleaseViewSchema),
});

export const CatalogSummaryResponseSchema = z.looseObject({
  chartCount: z.number().int().nonnegative(),
  releaseCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  quotaBytes: z.number().int().nonnegative(),
  catalogRevision: z.number().int(),
  charts: z.array(ChartSummaryItemSchema),
});

const ActiveReferenceSchema = z.looseObject({
  source: z.string(),
  target: z.string(),
});

export const YankResponseSchema = z.looseObject({
  chart: z.string(),
  version: z.string(),
  dryRun: z.boolean(),
  yanked: z.boolean(),
  alreadyYanked: z.boolean(),
  wouldYank: z.boolean(),
  blocked: z.boolean(),
  yankedAt: z.string().optional(),
  reason: z.string().optional(),
  archivePreserved: z.boolean(),
  archiveFilename: z.string(),
  activeReferences: z.array(ActiveReferenceSchema),
});

export const UnyankResponseSchema = z.looseObject({
  chart: z.string(),
  version: z.string(),
  dryRun: z.boolean(),
  yanked: z.boolean(),
  alreadyActive: z.boolean(),
  archiveFilename: z.string(),
});

const ErrorBodySchema = z.looseObject({
  error: z.string().optional(),
  code: z.string().optional(),
  activeReferences: z.array(ActiveReferenceSchema).optional(),
});

export function printLine(line: string): void {
  process.stdout.write(`${line}\n`);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(1)} ${units[idx] ?? "TiB"}`;
}

export async function formatApiError(res: Response): Promise<string> {
  const status = String(res.status);
  const raw = await res.text().catch(() => "");
  if (raw.trim() === "") return `Charts API returned ${status}`;
  try {
    const parsed = ErrorBodySchema.safeParse(JSON.parse(raw));
    if (parsed.success && parsed.data.error !== undefined) {
      const refs = parsed.data.activeReferences;
      const refSuffix =
        refs !== undefined && refs.length > 0
          ? ` [${refs.map((r) => `${r.source}:${r.target}`).join(", ")}]`
          : "";
      return `Charts API returned ${status}: ${parsed.data.error}${refSuffix}`;
    }
  } catch {
    // Non-JSON error body; fall through to bounded text.
  }
  return `Charts API returned ${status}: ${raw.trim().slice(0, 200)}`;
}

export function formatReleaseLine(rel: ChartReleaseView): string {
  const yankedTag = rel.yanked === true ? " [YANKED]" : "";
  const shortDigest = rel.digest.slice(0, 12);
  return `${rel.version}${yankedTag} app=${rel.appVersion} size=${formatBytes(rel.sizeBytes)} created=${rel.created} digest=${shortDigest}`;
}

export function printReleaseDetail(rel: ChartReleaseView): void {
  const yankedTag = rel.yanked === true ? " [YANKED]" : "";
  printLine(`${rel.name}@${rel.version}${yankedTag}`);
  printLine(`  appVersion=${rel.appVersion} apiVersion=${rel.apiVersion}`);
  printLine(`  created=${rel.created} size=${formatBytes(rel.sizeBytes)}`);
  printLine(`  digest=${rel.digest}`);
  if (rel.urls.length > 0) printLine(`  urls=${rel.urls.join(", ")}`);
  if (rel.description !== "") printLine(`  description=${rel.description}`);
  if (rel.contentFingerprint != null && rel.contentFingerprint !== "") {
    printLine(`  contentFingerprint=${rel.contentFingerprint}`);
  }
  if (rel.yankedAt !== undefined) printLine(`  yankedAt=${rel.yankedAt}`);
  if (rel.yankReason !== undefined) printLine(`  yankReason=${rel.yankReason}`);
}
