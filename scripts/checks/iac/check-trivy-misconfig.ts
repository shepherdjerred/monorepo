// Runs `trivy config --severity HIGH,CRITICAL` over synthesized cdk8s
// Kubernetes manifests (`src/cdk8s/dist`) and homelab Dockerfiles (`images/`).
//
// Complements `check:kube-linter` and `fleet-policy.test.ts` with Trivy's
// built-in Kubernetes (KSV-*) and Dockerfile (DS-*) misconfiguration checks
// offline (`--skip-check-update --skip-version-check --disable-telemetry`).
//
// Pre-existing architectural exceptions are tracked in
// `check-trivy-misconfig-baseline.ts` with bidirectional shrink-only
// enforcement: any new HIGH/CRITICAL finding fails CI, and any resolved entry
// fails until deleted from the allowlist.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import baselineEntries from "./check-trivy-misconfig-baseline.json" with { type: "json" };

const KNOWN_TRIVY_MISCONFIG_FINDINGS: ReadonlySet<string> = new Set(
  baselineEntries,
);

const TrivyMisconfigurationSchema = z.object({
  ID: z.string(),
  Title: z.string(),
  Message: z.string(),
  Severity: z.string(),
  Resolution: z.string().optional(),
  Status: z.string().optional(),
});

const TrivyResultSchema = z.object({
  Target: z.string(),
  Class: z.string().optional(),
  Type: z.string().optional(),
  Misconfigurations: z.array(TrivyMisconfigurationSchema).nullable().optional(),
});

const TrivyConfigOutputSchema = z.object({
  Results: z.array(TrivyResultSchema).nullable().optional(),
});

type TrivyMisconfiguration = z.infer<typeof TrivyMisconfigurationSchema>;

type TrivyFinding = {
  scope: string;
  target: string;
  type: string;
  misconfiguration: TrivyMisconfiguration;
};

const SUBJECT_PATTERNS: readonly {
  readonly id?: string;
  readonly regex: RegExp;
  readonly format: (match: RegExpExecArray) => string;
}[] = [
  {
    id: "KSV-0109",
    regex: /ConfigMap '([^']+)' in '([^']+)' namespace/u,
    format: (match) => `ConfigMap/${match[2] ?? ""}/${match[1] ?? ""}`,
  },
  {
    regex: /Container '([^']+)' of (\S+) '([^']+)'/u,
    format: (match) => `${match[2] ?? ""}/${match[3] ?? ""}:${match[1] ?? ""}`,
  },
  {
    regex:
      /^(Deployment|DaemonSet|StatefulSet|Pod|Job|CronJob|Role|ClusterRole) '([^']+)'/u,
    format: (match) => `${match[1] ?? ""}/${match[2] ?? ""}`,
  },
  {
    regex:
      /^(deployment|daemonset|statefulset|pod|job|cronjob) (\S+) in (\S+) namespace/iu,
    format: (match) =>
      `${(match[1] ?? "").toLowerCase()}/${match[3] ?? ""}/${match[2] ?? ""}`,
  },
];

function extractSubject(
  type: string,
  misconfiguration: TrivyMisconfiguration,
): string {
  if (type === "dockerfile") {
    return "";
  }
  for (const pattern of SUBJECT_PATTERNS) {
    if (pattern.id !== undefined && pattern.id !== misconfiguration.ID) {
      continue;
    }
    const match = pattern.regex.exec(misconfiguration.Message);
    if (match !== null) {
      return pattern.format(match);
    }
  }
  return misconfiguration.Message;
}

function findingKey(finding: TrivyFinding): string {
  const normalizedTarget = finding.target.replaceAll("\\", "/");
  const subject = extractSubject(finding.type, finding.misconfiguration);
  const base = `${finding.scope}:${finding.misconfiguration.ID}:${normalizedTarget}`;
  return subject === "" ? base : `${base}:${subject}`;
}

type EvaluationResult = {
  unexpected: readonly { key: string; finding: TrivyFinding }[];
  stale: readonly string[];
  matchedCount: number;
};

function evaluateFindings(
  findings: readonly TrivyFinding[],
  allowlist: ReadonlySet<string>,
): EvaluationResult {
  const seen = new Map<string, TrivyFinding>();
  for (const finding of findings) {
    const key = findingKey(finding);
    if (!seen.has(key)) {
      seen.set(key, finding);
    }
  }

  const unexpected: { key: string; finding: TrivyFinding }[] = [];
  let matchedCount = 0;
  for (const [key, finding] of [...seen.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (allowlist.has(key)) {
      matchedCount += 1;
    } else {
      unexpected.push({ key, finding });
    }
  }

  const stale = [...allowlist]
    .filter((key) => !seen.has(key))
    .sort((a, b) => a.localeCompare(b));

  return { unexpected, stale, matchedCount };
}

function collectResultFindings(
  scope: string,
  entry: z.infer<typeof TrivyResultSchema>,
): TrivyFinding[] {
  const type = entry.Type ?? "unknown";
  const findings: TrivyFinding[] = [];
  for (const misconfiguration of entry.Misconfigurations ?? []) {
    if (
      misconfiguration.Status !== undefined &&
      misconfiguration.Status !== "FAIL"
    ) {
      continue;
    }
    findings.push({
      scope,
      target: entry.Target,
      type,
      misconfiguration,
    });
  }
  return findings;
}

async function runTrivyConfig(
  scope: string,
  targetPath: string,
): Promise<{ targetsScanned: number; findings: TrivyFinding[] }> {
  const cacheDir = await mkdtemp(
    path.join(os.tmpdir(), "trivy-misconfig-cache-"),
  );
  try {
    const result = Bun.spawnSync(
      [
        "trivy",
        "config",
        "--cache-dir",
        cacheDir,
        "--severity",
        "HIGH,CRITICAL",
        "--format",
        "json",
        "--quiet",
        "--skip-check-update",
        "--skip-version-check",
        "--disable-telemetry",
        "--exit-code",
        "0",
        targetPath,
      ],
      { stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const stdout = result.stdout.toString().trim();
    const stderr = result.stderr.toString().trim();
    if (result.exitCode !== 0) {
      throw new Error(
        `trivy config exited with code ${String(result.exitCode)} on ${targetPath}: ${stderr || stdout}`,
      );
    }
    if (stdout.length === 0) {
      throw new Error(
        `trivy config produced no JSON output on ${targetPath}: ${stderr}`,
      );
    }
    const parsed = TrivyConfigOutputSchema.parse(JSON.parse(stdout));
    const results = parsed.Results ?? [];
    const findings = results.flatMap((entry) =>
      collectResultFindings(scope, entry),
    );
    return { targetsScanned: results.length, findings };
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
}

function reportEvaluationFailures(evaluation: EvaluationResult): void {
  if (evaluation.unexpected.length > 0) {
    console.error(
      `trivy-misconfig: ${evaluation.unexpected.length.toString()} unexpected HIGH/CRITICAL violation(s):`,
    );
    for (const { key, finding } of evaluation.unexpected) {
      const resolution =
        finding.misconfiguration.Resolution === undefined
          ? ""
          : ` (${finding.misconfiguration.Resolution})`;
      console.error(
        `  - [${finding.misconfiguration.Severity}] ${key}: ${finding.misconfiguration.Message}${resolution}`,
      );
    }
  }
  if (evaluation.stale.length > 0) {
    console.error(
      `trivy-misconfig: ${evaluation.stale.length.toString()} stale allowlist entry/entries (delete from scripts/checks/iac/check-trivy-misconfig-baseline.json):`,
    );
    for (const key of evaluation.stale) {
      console.error(`  - ${key}`);
    }
  }
}

async function assertDistManifestsPresent(distDir: string): Promise<number> {
  const entries = await readdir(distDir);
  const count = entries.filter((entry) => entry.endsWith(".k8s.yaml")).length;
  if (count === 0) {
    throw new Error(
      `no synthesized manifests in ${distDir}; build @homelab/cdk8s first`,
    );
  }
  return count;
}

async function main(): Promise<void> {
  const homelabRoot = path.resolve(
    import.meta.dir,
    "../../../packages/homelab",
  );
  const explicitTargets = process.argv.slice(2);

  const scanJobs: { scope: string; targetPath: string }[] = [];
  if (explicitTargets.length > 0) {
    for (const target of explicitTargets) {
      scanJobs.push({ scope: "target", targetPath: target });
    }
  } else {
    const distDir = path.join(homelabRoot, "src/cdk8s/dist");
    await assertDistManifestsPresent(distDir);
    scanJobs.push(
      { scope: "cdk8s", targetPath: distDir },
      { scope: "dockerfile", targetPath: path.join(homelabRoot, "images") },
    );
  }

  const allowlist =
    explicitTargets.length > 0
      ? new Set<string>()
      : KNOWN_TRIVY_MISCONFIG_FINDINGS;

  let totalTargetsScanned = 0;
  const allFindings: TrivyFinding[] = [];
  for (const job of scanJobs) {
    const run = await runTrivyConfig(job.scope, job.targetPath);
    totalTargetsScanned += run.targetsScanned;
    allFindings.push(...run.findings);
  }

  const evaluation = evaluateFindings(allFindings, allowlist);
  if (evaluation.unexpected.length > 0 || evaluation.stale.length > 0) {
    reportEvaluationFailures(evaluation);
    process.exit(1);
  }

  console.log(
    `trivy-misconfig: validated ${totalTargetsScanned.toString()} target(s) across ${scanJobs.length.toString()} scope(s) (0 unexpected HIGH/CRITICAL violations, ${evaluation.matchedCount.toString()} ratcheted debt entries)`,
  );
}

if (import.meta.main) {
  await main();
}
