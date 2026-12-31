import { tmpdir } from "node:os";
import path from "node:path";
import type {
  RenovateTarget,
  SecurityAdvisorySeverity,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod";
import { captureCommand } from "#activities/command-runner.ts";
import { mapWithBoundedConcurrency } from "#activities/ops/renovate-delta/changelog-fetcher.ts";
import type { AdvisoryImpact } from "#activities/renovate/ranking-advisories.ts";
import { publicEvidenceUrl } from "#activities/renovate/ranking-diagnostics.ts";
import type { LookupTarget } from "#activities/renovate/ranking-report.ts";
import { higherAdvisorySeverity } from "./osv-severity.ts";

const CATALOG_FILE_PATH = "packages/version-catalog/src/catalog.json";
const DEFAULT_TRIVY_CACHE_DIR = "/woodpecker/trivy-db";
const DEFAULT_TRIVY_DB_METADATA = `${DEFAULT_TRIVY_CACHE_DIR}/db/metadata.json`;
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_PER_IMAGE_TIMEOUT_MS = 90_000;
const TRIVY_SCHEMA_VERSION = 2;
const SHA256_PATTERN = /^sha256:[a-f0-9]{64}$/u;

const TrivyImageVulnSchema = z.object({
  VulnerabilityID: z.string().min(1),
  PkgName: z.string().min(1),
  InstalledVersion: z.string().min(1),
  FixedVersion: z.string().optional(),
  Severity: z.enum(["CRITICAL", "HIGH", "MEDIUM", "LOW"]),
  PrimaryURL: z.string().optional(),
});

const TrivyImageReportSchema = z.object({
  SchemaVersion: z.literal(TRIVY_SCHEMA_VERSION),
  Results: z
    .array(
      z.object({
        Target: z.string().min(1),
        Vulnerabilities: z.array(TrivyImageVulnSchema).optional(),
      }),
    )
    .optional(),
});

export type TrivyImageVulnerability = {
  readonly id: string;
  readonly severity: SecurityAdvisorySeverity;
  readonly pkgName: string;
  readonly installedVersion: string;
  readonly primaryUrl?: string;
};

export type TrivyCommandRunner = (
  args: readonly string[],
  signal: AbortSignal,
) => Promise<{ readonly stdout: string; readonly exitCode: number }>;

type DockerScanPair = {
  readonly entry: LookupTarget;
  readonly currentRef: string;
  readonly targetRef: string;
};

function normalizeVulnId(raw: string): string {
  if (raw.toUpperCase().startsWith("CVE-")) return raw.toUpperCase();
  if (raw.toUpperCase().startsWith("GHSA-")) {
    return `GHSA-${raw.slice(5).toLowerCase()}`;
  }
  return raw;
}

function imageRepository(target: RenovateTarget): string | undefined {
  const name = target.lookupName ?? target.packageName;
  if (name === "") return undefined;
  const [host = "", ...rest] = name.split("/");
  const repo =
    rest.length > 0 && /[.:]|^localhost$/u.test(host)
      ? name
      : `${(target.registryUrl ?? "https://docker.io")
          .replace(/^https?:\/\//u, "")
          .replace(/\/+$/u, "")}/${name}`;
  // Skip OCI Helm charts and Talos bootable OS installer schematics.
  if (
    /\/(?:charts|helm-charts|argo-helm|minecraft-server-charts)\//u.test(
      repo,
    ) ||
    repo.startsWith("factory.talos.dev/")
  ) {
    return undefined;
  }
  return repo;
}

export function dockerImageRef(
  target: RenovateTarget,
  which: "current" | "target",
): string | undefined {
  if (target.datasource !== "docker") return undefined;
  const repo = imageRepository(target);
  if (repo === undefined) return undefined;
  const digest = which === "current" ? target.currentDigest : target.digest;
  if (digest !== null && SHA256_PATTERN.test(digest)) {
    return `${repo}@${digest}`;
  }
  const tag = which === "current" ? target.currentValue : target.targetValue;
  if (tag === null || tag === "") return undefined;
  return `${repo}:${tag}`;
}

export function parseTrivyImageVulnerabilities(
  json: string,
): ReadonlyMap<string, TrivyImageVulnerability> {
  const report = TrivyImageReportSchema.parse(JSON.parse(json));
  const byId = new Map<string, TrivyImageVulnerability>();
  for (const result of report.Results ?? []) {
    for (const vuln of result.Vulnerabilities ?? []) {
      const id = normalizeVulnId(vuln.VulnerabilityID);
      const primaryUrl = publicEvidenceUrl(vuln.PrimaryURL);
      const existing = byId.get(id);
      const severity =
        higherAdvisorySeverity(existing?.severity, vuln.Severity) ??
        vuln.Severity;
      byId.set(id, {
        id,
        severity,
        pkgName: vuln.PkgName,
        installedVersion: vuln.InstalledVersion,
        ...(primaryUrl === undefined
          ? existing?.primaryUrl === undefined
            ? {}
            : { primaryUrl: existing.primaryUrl }
          : { primaryUrl }),
      });
    }
  }
  return byId;
}

export function diffTrivyImageVulnerabilities(
  current: ReadonlyMap<string, TrivyImageVulnerability>,
  target: ReadonlyMap<string, TrivyImageVulnerability>,
): AdvisoryImpact | undefined {
  const fixed: string[] = [];
  const added: string[] = [];
  const evidenceUrls = new Set<string>();
  let maxFixedSeverity: SecurityAdvisorySeverity | undefined;
  for (const [id, vuln] of current) {
    if (target.has(id)) continue;
    fixed.push(id);
    maxFixedSeverity = higherAdvisorySeverity(maxFixedSeverity, vuln.severity);
    if (vuln.primaryUrl !== undefined) evidenceUrls.add(vuln.primaryUrl);
  }
  for (const [id, vuln] of target) {
    if (current.has(id)) continue;
    added.push(id);
    if (vuln.primaryUrl !== undefined) evidenceUrls.add(vuln.primaryUrl);
  }
  if (fixed.length === 0 && added.length === 0) return undefined;
  fixed.sort((left, right) => left.localeCompare(right));
  added.sort((left, right) => left.localeCompare(right));
  return {
    state: "assessed",
    fixed,
    added,
    source: "trivy",
    ...(maxFixedSeverity === undefined ? {} : { maxFixedSeverity }),
    ...(evidenceUrls.size === 0 ? {} : { evidenceUrls: [...evidenceUrls] }),
  };
}

export function buildRenovateTrivyImageCommand(input: {
  readonly imageRef: string;
  readonly cacheDir: string;
  readonly skipDbUpdate: boolean;
}): readonly string[] {
  return [
    "trivy",
    "image",
    "--image-src",
    "remote",
    "--format",
    "json",
    "--quiet",
    // Keep the vulnerability database on disk. Parallel scans cannot share
    // Trivy's default BoltDB layer cache, which takes an exclusive lock.
    "--cache-backend",
    "memory",
    ...(input.skipDbUpdate ? ["--skip-db-update"] : []),
    "--cache-dir",
    input.cacheDir,
    "--scanners",
    "vuln",
    "--severity",
    "HIGH,CRITICAL",
    "--pkg-types",
    "os,library",
    input.imageRef,
  ];
}

async function defaultRunTrivy(
  args: readonly string[],
  signal: AbortSignal,
): Promise<{ readonly stdout: string; readonly exitCode: number }> {
  const result = await captureCommand([...args], { cwd: tmpdir(), signal });
  return { stdout: result.stdout, exitCode: result.exitCode };
}

function isBinaryMissingError(error: unknown): boolean {
  return (
    error instanceof Error &&
    ("code" in error
      ? error.code === "ENOENT"
      : error.message.includes("ENOENT"))
  );
}

function collectCatalogDockerPairs(
  targets: readonly LookupTarget[],
): DockerScanPair[] {
  return targets.flatMap((entry) => {
    if (
      entry.target.datasource !== "docker" ||
      entry.target.filePath !== CATALOG_FILE_PATH
    ) {
      return [];
    }
    const currentRef = dockerImageRef(entry.target, "current");
    const targetRef = dockerImageRef(entry.target, "target");
    if (
      currentRef === undefined ||
      targetRef === undefined ||
      currentRef === targetRef
    ) {
      return [];
    }
    return [{ entry, currentRef, targetRef }];
  });
}

async function scanSingleImageRef(input: {
  readonly imageRef: string;
  readonly cacheDir: string;
  readonly skipDbUpdate: boolean;
  readonly perImageTimeoutMs: number;
  readonly runTrivy: TrivyCommandRunner;
  readonly signal?: AbortSignal;
}): Promise<
  | {
      readonly status: "ok";
      readonly vulns: ReadonlyMap<string, TrivyImageVulnerability>;
    }
  | { readonly status: "missing-binary" }
  | {
      readonly status: "failed";
      readonly reason: "timeout" | "command" | "report";
    }
> {
  input.signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(input.perImageTimeoutMs);
  const signal =
    input.signal === undefined
      ? timeout
      : AbortSignal.any([input.signal, timeout]);
  const args = buildRenovateTrivyImageCommand({
    imageRef: input.imageRef,
    cacheDir: input.cacheDir,
    skipDbUpdate: input.skipDbUpdate,
  });
  let result: Awaited<ReturnType<TrivyCommandRunner>>;
  try {
    result = await input.runTrivy(args, signal);
  } catch (error) {
    input.signal?.throwIfAborted();
    return isBinaryMissingError(error)
      ? { status: "missing-binary" }
      : { status: "failed", reason: timeout.aborted ? "timeout" : "command" };
  }
  input.signal?.throwIfAborted();
  if (timeout.aborted) return { status: "failed", reason: "timeout" };
  if (result.exitCode !== 0) return { status: "failed", reason: "command" };
  try {
    return {
      status: "ok",
      vulns: parseTrivyImageVulnerabilities(result.stdout),
    };
  } catch {
    return { status: "failed", reason: "report" };
  }
}

function buildDockerAdvisoryImpacts(
  pairs: readonly DockerScanPair[],
  scanned: ReadonlyMap<string, ReadonlyMap<string, TrivyImageVulnerability>>,
): ReadonlyMap<LookupTarget, AdvisoryImpact> {
  const impacts = new Map<LookupTarget, AdvisoryImpact>();
  for (const { entry, currentRef, targetRef } of pairs) {
    const before = scanned.get(currentRef);
    const after = scanned.get(targetRef);
    if (before === undefined || after === undefined) continue;
    const impact = diffTrivyImageVulnerabilities(before, after);
    if (impact !== undefined) impacts.set(entry, impact);
  }
  return impacts;
}

export async function scanDockerImageAdvisories(
  targets: readonly LookupTarget[],
  options: {
    readonly tempDir?: string;
    readonly trivyDbMetadataPath?: string;
    readonly runTrivy?: TrivyCommandRunner;
    readonly signal?: AbortSignal;
    readonly concurrency?: number;
    readonly deadlineMs?: number;
    readonly perImageTimeoutMs?: number;
  } = {},
): Promise<{
  readonly impacts: ReadonlyMap<LookupTarget, AdvisoryImpact>;
  readonly warnings: string[];
}> {
  const pairs = collectCatalogDockerPairs(targets);
  if (pairs.length === 0) return { impacts: new Map(), warnings: [] };

  const warnings: string[] = [];
  let skipped = 0;

  const metadataPath = options.trivyDbMetadataPath ?? DEFAULT_TRIVY_DB_METADATA;
  const warmDb = await Bun.file(metadataPath).exists();
  const cacheDir = warmDb
    ? path.dirname(path.dirname(metadataPath))
    : path.join(options.tempDir ?? tmpdir(), "trivy-cache");
  const uniqueRefs = [
    ...new Set(pairs.flatMap((pair) => [pair.currentRef, pair.targetRef])),
  ];

  const scanState = { scannerUnavailable: false };
  const failures = { timeout: 0, command: 0, report: 0 };
  const scanned = new Map<
    string,
    ReadonlyMap<string, TrivyImageVulnerability>
  >();

  await mapWithBoundedConcurrency(
    uniqueRefs,
    options.concurrency ?? DEFAULT_CONCURRENCY,
    async (imageRef) => {
      if (scanState.scannerUnavailable) return;
      options.signal?.throwIfAborted();
      const remaining = (options.deadlineMs ?? Infinity) - Date.now();
      if (remaining <= 0) {
        skipped += 1;
        return;
      }
      const outcome = await scanSingleImageRef({
        imageRef,
        cacheDir,
        skipDbUpdate: warmDb,
        perImageTimeoutMs: Math.min(
          remaining,
          options.perImageTimeoutMs ?? DEFAULT_PER_IMAGE_TIMEOUT_MS,
        ),
        runTrivy: options.runTrivy ?? defaultRunTrivy,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      if (outcome.status === "missing-binary") {
        scanState.scannerUnavailable = true;
      } else if (outcome.status === "failed") {
        failures[outcome.reason] += 1;
      } else {
        scanned.set(imageRef, outcome.vulns);
      }
    },
  );

  if (scanState.scannerUnavailable) {
    return {
      impacts: new Map(),
      warnings: [
        ...warnings,
        "Trivy image vulnerability scanner is unavailable; skipped Docker image CVE scan.",
      ],
    };
  }

  if (skipped > 0) {
    warnings.push(
      `Trivy reached its ranking deadline before scanning ${String(skipped)} of ${String(uniqueRefs.length)} unique image references.`,
    );
  }
  const failed = failures.timeout + failures.command + failures.report;
  if (failed > 0) {
    warnings.push(
      `Trivy image CVE scan failed for ${String(failed)} of ${String(uniqueRefs.length - skipped)} image references (${String(failures.timeout)} timed out, ${String(failures.command)} command failures, ${String(failures.report)} invalid reports).`,
    );
  }
  return {
    impacts: buildDockerAdvisoryImpacts(pairs, scanned),
    warnings,
  };
}
