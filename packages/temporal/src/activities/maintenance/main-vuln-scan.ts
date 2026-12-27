import { z } from "zod/v4";
import {
  maintenanceActivityHooks,
  spawnMaintenanceCommandCapturingStdout,
  type MaintenanceCommandHooks,
} from "./maintenance.ts";
import { maintenanceCommandEnvironment } from "./commands/maintenance-commands.ts";
import {
  mainRepositoryScanCommand,
  withMainRepositoryScan,
} from "./main-repository-scan.ts";
import type {
  ClusterImageRef,
  MainVulnScanResult,
  MainVulnScanVulnerability,
} from "#shared/reports/main-vuln-scan-report.ts";

/**
 * The warm Trivy database PVC mounted into the maintenance worker — kept fresh
 * every six hours by `ci-trivy-db-refresh`, which is why the scan runs
 * with `--skip-db-update` on the maintenance queue instead of downloading a
 * database per run on an unscoped worker.
 */
const TRIVY_CACHE_DIR = "/woodpecker/trivy-db";
const TRIVY_DB_METADATA_PATH = `${TRIVY_CACHE_DIR}/db/metadata.json`;
const EXCERPT_LIMIT = 2000;
const IMAGE_SCAN_CACHE_MAX_ENTRIES = 500;

/**
 * Minimal schema for the slice of Trivy's JSON report this scan consumes.
 * Severity is a closed enum on purpose: the command requests only
 * HIGH,CRITICAL, so anything else appearing is a contract change that should
 * fail loudly rather than be silently bucketed.
 */
const TrivyVulnerabilitySchema = z.object({
  VulnerabilityID: z.string().min(1),
  PkgName: z.string().min(1),
  InstalledVersion: z.string().min(1),
  FixedVersion: z.string().optional(),
  Severity: z.enum(["HIGH", "CRITICAL"]),
  Title: z.string().optional(),
  PrimaryURL: z.string().optional(),
});

const TrivyResultSchema = z.object({
  Target: z.string().min(1),
  Vulnerabilities: z.array(TrivyVulnerabilitySchema).optional(),
});

/**
 * `Results` is legitimately absent from a clean scan — trivy 0.72.0 emits only
 * the envelope (`SchemaVersion`, `Trivy`, `ArtifactName`, …) when it finds
 * nothing. An optional-only schema therefore cannot tell "nothing found" from
 * "the top-level contract drifted", and the latter would publish a false
 * `clear` report and resolve a live critical alert.
 *
 * Pinning the expected `SchemaVersion` closes that: `{}` or a renamed result
 * field fails loudly instead of reading as a clean scan. The trivy binary is
 * version-pinned in the worker image, so a schema bump is a deliberate,
 * reviewed event rather than a surprise.
 */
const TRIVY_SCHEMA_VERSION = 2;

const TrivyReportSchema = z.object({
  SchemaVersion: z.literal(TRIVY_SCHEMA_VERSION),
  Results: z.array(TrivyResultSchema).optional(),
});

const TrivyDbMetadataSchema = z.object({
  UpdatedAt: z.string().min(1),
});

export type ParseTrivyReportMetadata = {
  readonly source?: "fs" | "image";
  readonly imageDigest?: string;
  readonly imageRepo?: string;
};

/** Pure: Trivy JSON text → typed HIGH/CRITICAL vulnerability list. */
export function parseTrivyReport(
  json: string,
  metadata?: ParseTrivyReportMetadata,
): MainVulnScanVulnerability[] {
  const report = TrivyReportSchema.parse(JSON.parse(json));
  return (report.Results ?? []).flatMap((result) =>
    (result.Vulnerabilities ?? []).map((vulnerability) => ({
      vulnerabilityId: vulnerability.VulnerabilityID,
      pkgName: vulnerability.PkgName,
      installedVersion: vulnerability.InstalledVersion,
      severity: vulnerability.Severity,
      target: result.Target,
      ...(vulnerability.FixedVersion === undefined
        ? {}
        : { fixedVersion: vulnerability.FixedVersion }),
      ...(vulnerability.Title === undefined
        ? {}
        : { title: vulnerability.Title }),
      ...(vulnerability.PrimaryURL === undefined
        ? {}
        : { primaryUrl: vulnerability.PrimaryURL }),
      ...(metadata?.source === undefined ? {} : { source: metadata.source }),
      ...(metadata?.imageDigest === undefined
        ? {}
        : { imageDigest: metadata.imageDigest }),
      ...(metadata?.imageRepo === undefined
        ? {}
        : { imageRepo: metadata.imageRepo }),
    })),
  );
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

const TRIVY_SCAN_COMMAND = [
  "trivy",
  "fs",
  "--format",
  "json",
  "--skip-db-update",
  "--cache-dir",
  TRIVY_CACHE_DIR,
  "--scanners",
  "vuln",
  "--severity",
  "HIGH,CRITICAL",
  "--skip-dirs",
  "node_modules",
  "--skip-dirs",
  "sandbox",
  ".",
] as const;

/** Pure: constructs the `trivy image` command for a single running cluster image. */
export function buildTrivyImageScanCommand(
  image: ClusterImageRef,
  cacheDir = TRIVY_CACHE_DIR,
): readonly string[] {
  return [
    "trivy",
    "image",
    "--image-src",
    "remote",
    "--format",
    "json",
    "--skip-db-update",
    "--cache-dir",
    cacheDir,
    "--scanners",
    "vuln",
    "--severity",
    "HIGH,CRITICAL",
    "--pkg-types",
    image.isFirstParty ? "os" : "os,library",
    image.imageRef,
  ];
}

export function imageScanCacheKey(
  image: ClusterImageRef,
  trivyDbUpdatedAt: string,
): string {
  const pkgTypes = image.isFirstParty ? "os" : "os,library";
  return `${image.digest}::${trivyDbUpdatedAt}::${pkgTypes}`;
}

export async function readTrivyDbUpdatedAt(
  metadataPath = TRIVY_DB_METADATA_PATH,
): Promise<string> {
  try {
    const file = Bun.file(metadataPath);
    if (!(await file.exists())) {
      return "unknown";
    }
    const parsed = TrivyDbMetadataSchema.safeParse(
      JSON.parse(await file.text()),
    );
    return parsed.success ? parsed.data.UpdatedAt : "unknown";
  } catch {
    return "unknown";
  }
}

const inMemoryImageScanCache = new Map<string, MainVulnScanVulnerability[]>();

function rememberImageScan(
  cache: Map<string, MainVulnScanVulnerability[]>,
  key: string,
  vulnerabilities: MainVulnScanVulnerability[],
): void {
  if (cache.size >= IMAGE_SCAN_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  cache.set(key, vulnerabilities);
}

export type ScanClusterImagesDependencies = {
  readonly runImageScan?: (
    commandArgs: readonly string[],
    env: Record<string, string>,
  ) => Promise<{ stdout: string; exitCode: number }>;
  readonly cache?: Map<string, MainVulnScanVulnerability[]>;
  readonly trivyDbUpdatedAt?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
};

function deduplicateClusterImages(
  clusterImages: readonly ClusterImageRef[],
): ClusterImageRef[] {
  const deduped = new Map<string, ClusterImageRef>();
  for (const image of clusterImages) {
    if (!deduped.has(image.digest)) {
      deduped.set(image.digest, image);
    }
  }
  return [...deduped.values()];
}

function buildImageCommandEnv(
  sourceEnv: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const dockerConfig = sourceEnv["DOCKER_CONFIG"]?.trim();
  return maintenanceCommandEnvironment(
    dockerConfig === undefined || dockerConfig === ""
      ? {}
      : { DOCKER_CONFIG: dockerConfig },
  );
}

async function scanSingleClusterImage(params: {
  readonly image: ClusterImageRef;
  readonly trivyDbUpdatedAt: string;
  readonly cache: Map<string, MainVulnScanVulnerability[]>;
  readonly commandEnv: Record<string, string>;
  readonly runImageScan: (
    commandArgs: readonly string[],
    env: Record<string, string>,
  ) => Promise<{ stdout: string; exitCode: number }>;
}): Promise<{
  vulnerabilities: MainVulnScanVulnerability[];
  scanned: boolean;
  warning?: string;
}> {
  const key = imageScanCacheKey(params.image, params.trivyDbUpdatedAt);
  const cached = params.cache.get(key);
  if (cached !== undefined) {
    return { vulnerabilities: cached, scanned: true };
  }
  try {
    const commandArgs = buildTrivyImageScanCommand(params.image);
    const scan = await params.runImageScan(commandArgs, params.commandEnv);
    const parsed = parseTrivyReport(scan.stdout, {
      source: "image",
      imageDigest: params.image.digest,
      imageRepo: params.image.repository,
    });
    rememberImageScan(params.cache, key, parsed);
    return { vulnerabilities: parsed, scanned: true };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      vulnerabilities: [],
      scanned: false,
      warning: `Image scan skipped for ${params.image.repository}@${params.image.digest.slice(0, 19)}: ${message.slice(0, 200)}`,
    };
  }
}

export async function scanClusterImages(
  clusterImages: readonly ClusterImageRef[],
  hooks?: MaintenanceCommandHooks,
  deps: ScanClusterImagesDependencies = {},
): Promise<{
  vulnerabilities: MainVulnScanVulnerability[];
  scannedImageCount: number;
  warnings: string[];
}> {
  if (clusterImages.length === 0) {
    return { vulnerabilities: [], scannedImageCount: 0, warnings: [] };
  }

  const trivyDbUpdatedAt =
    deps.trivyDbUpdatedAt ?? (await readTrivyDbUpdatedAt());
  const cache = deps.cache ?? inMemoryImageScanCache;
  const commandEnv = buildImageCommandEnv(deps.env ?? Bun.env);
  const runImageScan =
    deps.runImageScan ??
    ((commandArgs: readonly string[], env: Record<string, string>) =>
      spawnMaintenanceCommandCapturingStdout(
        {
          kind: "main-vuln-scan",
          command: commandArgs,
          cwd: "/tmp",
          env,
          secretValues: [],
        },
        hooks ?? maintenanceActivityHooks(),
      ));

  const vulnerabilities: MainVulnScanVulnerability[] = [];
  const warnings: string[] = [];
  let scannedImageCount = 0;

  for (const image of deduplicateClusterImages(clusterImages)) {
    const outcome = await scanSingleClusterImage({
      image,
      trivyDbUpdatedAt,
      cache,
      commandEnv,
      runImageScan,
    });
    vulnerabilities.push(...outcome.vulnerabilities);
    if (outcome.scanned) scannedImageCount += 1;
    if (outcome.warning !== undefined) warnings.push(outcome.warning);
  }

  return { vulnerabilities, scannedImageCount, warnings };
}

export type ScanMainForVulnerabilitiesInput = {
  readonly clusterImages?: readonly ClusterImageRef[];
};

/**
 * Shallow-clones current `main` (the repo is public — no credentials) and runs
 * a Trivy filesystem scan for HIGH/CRITICAL vulnerabilities against the warm
 * Woodpecker Trivy database. When `clusterImages` are supplied, also scans each
 * unique running cluster image with `trivy image --image-src remote`.
 *
 * Runs on the maintenance queue: that worker mounts the warm DB PVC, and its
 * single activity slot cannot race the six-hourly DB refresh writer.
 */
async function scanMainForVulnerabilities(
  input?: ScanMainForVulnerabilitiesInput,
  hooks: MaintenanceCommandHooks = maintenanceActivityHooks(),
): Promise<MainVulnScanResult> {
  return withMainRepositoryScan(
    "main-vuln-scan",
    hooks,
    async ({ repoDir, repoSha }) => {
      const scan = await spawnMaintenanceCommandCapturingStdout(
        mainRepositoryScanCommand(
          "main-vuln-scan",
          TRIVY_SCAN_COMMAND,
          repoDir,
        ),
        hooks,
      );
      const fsVulnerabilities = parseTrivyReport(scan.stdout, { source: "fs" });
      const imageScan = await scanClusterImages(
        input?.clusterImages ?? [],
        hooks,
      );
      const vulnerabilities = [
        ...fsVulnerabilities,
        ...imageScan.vulnerabilities,
      ];
      return {
        observedAt: new Date().toISOString(),
        repoSha,
        command: TRIVY_SCAN_COMMAND.join(" "),
        exitCode: scan.exitCode,
        vulnerabilities,
        excerpt: buildScanExcerpt(vulnerabilities),
        ...(imageScan.scannedImageCount === 0
          ? {}
          : { scannedImageCount: imageScan.scannedImageCount }),
        ...(imageScan.warnings.length === 0
          ? {}
          : { warnings: imageScan.warnings }),
      };
    },
  );
}

export const mainVulnScanActivities = {
  async scanMainForVulnerabilities(
    input?: ScanMainForVulnerabilitiesInput,
  ): Promise<MainVulnScanResult> {
    return scanMainForVulnerabilities(input);
  },
};

export type MainVulnScanActivities = typeof mainVulnScanActivities;
