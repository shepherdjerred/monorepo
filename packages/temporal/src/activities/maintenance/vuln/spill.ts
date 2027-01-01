import { z } from "zod/v4";
import {
  readJson,
  reportReceiptStore,
  writeJson,
  type ReportReceiptStore,
} from "#activities/reports/report-object-store.ts";
import {
  groupVulnerabilities,
  type MainVulnScanResult,
  type MainVulnScanSpillRef,
  type MainVulnScanVulnerability,
} from "#shared/reports/main-vuln-scan-report.ts";

/**
 * Ephemeral 7-day-expiring SeaweedFS bucket accessible to both
 * `temporal-maintenance-worker` (via `ci-seaweedfs-credentials`) and
 * `temporal-reports-worker` (via Temporal's S3 credentials).
 */
export const MAIN_VULN_SCAN_SPILL_BUCKET = "ci-handoff";
export const MAX_INLINE_FIXABLE_IMAGE_VULNS = 50;
const MAX_INLINE_TITLE_CHARS = 200;
const EXCERPT_LIMIT = 2000;

const SpilledVulnerabilitySchema = z.object({
  workloads: z.array(z.string()).optional(),
  vulnerabilityId: z.string().min(1),
  pkgName: z.string().min(1),
  installedVersion: z.string().min(1),
  fixedVersion: z.string().optional(),
  severity: z.enum(["HIGH", "CRITICAL"]),
  target: z.string().min(1),
  title: z.string().optional(),
  primaryUrl: z.string().optional(),
  source: z.enum(["fs", "image"]).optional(),
  imageDigest: z.string().optional(),
  imageRepo: z.string().optional(),
});

const MainVulnScanSpillPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  observedAt: z.string().min(1),
  repoSha: z.string().min(1),
  vulnerabilities: z.array(SpilledVulnerabilitySchema),
});

function truncateTitle(
  vulnerability: MainVulnScanVulnerability,
): MainVulnScanVulnerability {
  if (
    vulnerability.title === undefined ||
    vulnerability.title.length <= MAX_INLINE_TITLE_CHARS
  ) {
    return vulnerability;
  }
  return {
    ...vulnerability,
    title: `${vulnerability.title.slice(0, MAX_INLINE_TITLE_CHARS - 1)}…`,
  };
}

/**
 * Bounded fixable subset of cluster-image vulnerabilities carried inline for
 * immediate report visibility without bloating Temporal history payloads.
 */
export function selectInlineFixableImageVulnerabilities(
  vulnerabilities: readonly MainVulnScanVulnerability[],
  limit = MAX_INLINE_FIXABLE_IMAGE_VULNS,
): MainVulnScanVulnerability[] {
  const fixableGroups = groupVulnerabilities(
    vulnerabilities.filter(
      (vulnerability) => vulnerability.fixedVersion !== undefined,
    ),
  );
  return fixableGroups
    .toSorted((left, right) => {
      if (left.severity !== right.severity) {
        return left.severity === "CRITICAL" ? -1 : 1;
      }
      return (
        left.vulnerabilityId.localeCompare(right.vulnerabilityId) ||
        left.pkgName.localeCompare(right.pkgName) ||
        (left.imageRepo ?? "").localeCompare(right.imageRepo ?? "")
      );
    })
    .slice(0, limit)
    .map(({ targets: _targets, ...vulnerability }) =>
      truncateTitle(vulnerability),
    );
}

export function summarizeClusterImageVulnerabilities(
  vulnerabilities: readonly MainVulnScanVulnerability[],
): Omit<MainVulnScanSpillRef, "bucket" | "key"> {
  const criticalCount = vulnerabilities.filter(
    (vulnerability) => vulnerability.severity === "CRITICAL",
  ).length;
  const groups = groupVulnerabilities(vulnerabilities);
  const criticalGroupCount = groups.filter(
    (group) => group.severity === "CRITICAL",
  ).length;
  return {
    totalCount: vulnerabilities.length,
    criticalCount,
    highCount: vulnerabilities.length - criticalCount,
    groupedCount: groups.length,
    criticalGroupCount,
    highGroupCount: groups.length - criticalGroupCount,
  };
}

export type MainVulnScanSpillStore = {
  readonly bucket: string;
  readonly writeJson: (key: string, value: unknown) => Promise<void>;
  readonly readJson: <T>(
    key: string,
    schema: z.ZodType<T>,
  ) => Promise<T | undefined>;
};

export function createInMemoryVulnSpillStore(
  bucket = MAIN_VULN_SCAN_SPILL_BUCKET,
): {
  readonly store: MainVulnScanSpillStore;
  readonly objects: Map<string, string>;
} {
  const objects = new Map<string, string>();
  return {
    objects,
    store: {
      bucket,
      writeJson: (key, value) => {
        objects.set(`${bucket}/${key}`, JSON.stringify(value));
        return Promise.resolve();
      },
      readJson: <T>(key: string, schema: z.ZodType<T>) => {
        const raw = objects.get(`${bucket}/${key}`);
        return Promise.resolve(
          raw === undefined ? undefined : schema.parse(JSON.parse(raw)),
        );
      },
    },
  };
}

function defaultSpillStore(
  bucket = MAIN_VULN_SCAN_SPILL_BUCKET,
): MainVulnScanSpillStore {
  const s3Store: ReportReceiptStore = { ...reportReceiptStore(), bucket };
  return {
    bucket,
    writeJson: (key, value) => writeJson(s3Store, key, value),
    readJson: async <T>(key: string, schema: z.ZodType<T>) => {
      const found = await readJson(s3Store, key, schema);
      return found?.value;
    },
  };
}

export async function spillClusterImageVulnerabilities(input: {
  readonly observedAt: string;
  readonly repoSha: string;
  readonly vulnerabilities: readonly MainVulnScanVulnerability[];
  readonly store?: MainVulnScanSpillStore;
}): Promise<{
  readonly ref: MainVulnScanSpillRef;
  readonly inlineSubset: MainVulnScanVulnerability[];
}> {
  const store = input.store ?? defaultSpillStore();
  const dateSegment = input.observedAt.slice(0, 10);
  const key = `main-vuln-scan/${dateSegment}/${input.repoSha.slice(0, 12)}-${crypto.randomUUID()}.json`;
  await store.writeJson(key, {
    schemaVersion: 1,
    observedAt: input.observedAt,
    repoSha: input.repoSha,
    vulnerabilities: input.vulnerabilities,
  });
  return {
    ref: {
      bucket: store.bucket,
      key,
      ...summarizeClusterImageVulnerabilities(input.vulnerabilities),
    },
    inlineSubset: selectInlineFixableImageVulnerabilities(
      input.vulnerabilities,
    ),
  };
}

export async function readSpilledClusterImageVulnerabilities(
  ref: Pick<MainVulnScanSpillRef, "bucket" | "key">,
  store?: MainVulnScanSpillStore,
): Promise<MainVulnScanVulnerability[]> {
  const resolvedStore = store ?? defaultSpillStore(ref.bucket);
  const stored = await resolvedStore.readJson(
    ref.key,
    MainVulnScanSpillPayloadSchema,
  );
  if (stored === undefined) {
    throw new Error(
      `Spilled main-vuln-scan cluster image payload not found at s3://${resolvedStore.bucket}/${ref.key}`,
    );
  }
  return stored.vulnerabilities.map((vulnerability) => ({
    vulnerabilityId: vulnerability.vulnerabilityId,
    pkgName: vulnerability.pkgName,
    installedVersion: vulnerability.installedVersion,
    severity: vulnerability.severity,
    target: vulnerability.target,
    ...(vulnerability.fixedVersion === undefined
      ? {}
      : { fixedVersion: vulnerability.fixedVersion }),
    ...(vulnerability.title === undefined
      ? {}
      : { title: vulnerability.title }),
    ...(vulnerability.primaryUrl === undefined
      ? {}
      : { primaryUrl: vulnerability.primaryUrl }),
    ...(vulnerability.source === undefined
      ? {}
      : { source: vulnerability.source }),
    ...(vulnerability.imageDigest === undefined
      ? {}
      : { imageDigest: vulnerability.imageDigest }),
    ...(vulnerability.imageRepo === undefined
      ? {}
      : { imageRepo: vulnerability.imageRepo }),
  }));
}

/** Pure: bounded plain-text evidence excerpt for the report receipt. */
export function buildScanExcerpt(
  vulnerabilities: readonly MainVulnScanVulnerability[],
): string {
  if (vulnerabilities.length === 0) {
    return "0 HIGH/CRITICAL vulnerabilities";
  }
  const lines = vulnerabilities.map((vulnerability) => {
    const location =
      vulnerability.source === "image" && vulnerability.imageRepo !== undefined
        ? `${vulnerability.imageRepo}:${vulnerability.target}`
        : vulnerability.target;
    return `${vulnerability.severity} ${vulnerability.vulnerabilityId} ${vulnerability.pkgName}@${vulnerability.installedVersion} (${location})`;
  });
  return [`${String(vulnerabilities.length)} HIGH/CRITICAL:`, ...lines]
    .join("\n")
    .slice(0, EXCERPT_LIMIT);
}

/**
 * Keeps FS vulnerabilities inline and spills the full cluster-image
 * vulnerability list to SeaweedFS S3 when non-empty so the Temporal activity
 * result stays well under the 512 KB warning threshold.
 */
export async function buildMainVulnScanActivityResult(input: {
  readonly observedAt: string;
  readonly repoSha: string;
  readonly command: string;
  readonly exitCode: number;
  readonly fsVulnerabilities: readonly MainVulnScanVulnerability[];
  readonly imageVulnerabilities: readonly MainVulnScanVulnerability[];
  readonly scannedImageCount: number;
  readonly warnings: readonly string[];
  readonly spillStore?: MainVulnScanSpillStore;
}): Promise<MainVulnScanResult> {
  const allVulnerabilities = [
    ...input.fsVulnerabilities,
    ...input.imageVulnerabilities,
  ];
  const excerpt = buildScanExcerpt(allVulnerabilities);
  if (input.imageVulnerabilities.length === 0) {
    return {
      observedAt: input.observedAt,
      repoSha: input.repoSha,
      command: input.command,
      exitCode: input.exitCode,
      vulnerabilities: [...input.fsVulnerabilities],
      excerpt,
      ...(input.scannedImageCount === 0
        ? {}
        : { scannedImageCount: input.scannedImageCount }),
      ...(input.warnings.length === 0 ? {} : { warnings: [...input.warnings] }),
    };
  }
  const spilled = await spillClusterImageVulnerabilities({
    observedAt: input.observedAt,
    repoSha: input.repoSha,
    vulnerabilities: input.imageVulnerabilities,
    ...(input.spillStore === undefined ? {} : { store: input.spillStore }),
  });
  return {
    observedAt: input.observedAt,
    repoSha: input.repoSha,
    command: input.command,
    exitCode: input.exitCode,
    vulnerabilities: [...input.fsVulnerabilities, ...spilled.inlineSubset],
    excerpt,
    imageVulnerabilitiesRef: spilled.ref,
    ...(input.scannedImageCount === 0
      ? {}
      : { scannedImageCount: input.scannedImageCount }),
    ...(input.warnings.length === 0 ? {} : { warnings: [...input.warnings] }),
  };
}

/** Never count the bounded inline image sample alongside the full spill. */
export async function loadMainVulnObservations(
  result: MainVulnScanResult,
  store?: MainVulnScanSpillStore,
): Promise<MainVulnScanVulnerability[]> {
  if (result.imageVulnerabilitiesRef === undefined)
    return result.vulnerabilities;
  const images = await readSpilledClusterImageVulnerabilities(
    result.imageVulnerabilitiesRef,
    store,
  );
  if (images.length !== result.imageVulnerabilitiesRef.totalCount)
    throw new Error("Incomplete Trivy image spill");
  return [
    ...result.vulnerabilities.filter((v) => v.source !== "image"),
    ...images,
  ];
}
