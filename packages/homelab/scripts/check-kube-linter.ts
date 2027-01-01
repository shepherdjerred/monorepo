// Runs kube-linter over the synthesized cdk8s manifests using
// packages/homelab/.kube-linter.yaml.
//
// Complements fleet-policy.test.ts with upstream Kubernetes security and
// reliability checks (unset-cpu-requirements, liveness/readiness ports,
// privileged containers, host mounts, dangling services, PDB eviction policy,
// anti-affinity, etc.).
//
// Pre-existing architectural exceptions and drift from while kube-linter was
// unwired are tracked in KNOWN_KUBE_LINTER_FINDINGS with bidirectional
// enforcement: any new violation fails CI, and any resolved entry fails until
// removed so the allowlist only shrinks. Do not add new entries to make a new
// workload pass; fix the workload instead.
import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const KubeLinterReportSchema = z.object({
  Check: z.string(),
  Remediation: z.string().optional(),
  Diagnostic: z.object({
    Message: z.string(),
  }),
  Object: z.object({
    Metadata: z.object({
      FilePath: z.string(),
    }),
    K8sObject: z.object({
      Namespace: z.string().optional(),
      Name: z.string(),
      GroupVersionKind: z.object({
        Kind: z.string(),
      }),
    }),
  }),
});

const KubeLinterOutputSchema = z.object({
  Checks: z
    .array(z.object({ name: z.string() }))
    .nullable()
    .optional(),
  Reports: z.array(KubeLinterReportSchema).nullable().optional(),
});

type KubeLinterReport = z.infer<typeof KubeLinterReportSchema>;

const WOODPECKER_AGENT_POOLS = [
  "completion",
  "main",
  "main-ram",
  "maintenance",
  "pr",
  "pr-light",
  "pr-ram",
  "review",
] as const;

const WOODPECKER_NATIVE_SECRETS_ENV =
  "WOODPECKER_BACKEND_K8S_ALLOW_NATIVE_SECRETS";

function woodpeckerAgentFindings(): string[] {
  return WOODPECKER_AGENT_POOLS.flatMap((pool) => {
    const deployment = `woodpecker/Deployment/woodpecker-woodpecker-agent-${pool}:woodpecker-agent`;
    return [
      `env-var-secret:${deployment}:${WOODPECKER_NATIVE_SECRETS_ENV}`,
      `no-read-only-root-fs:${deployment}`,
      `run-as-non-root:${deployment}`,
    ];
  });
}

/**
 * Known pre-existing findings as of re-wiring kube-linter into VERIFY_TASKS.
 * Enforced bidirectionally: new findings fail, and stale entries fail until
 * deleted.
 */
const KNOWN_KUBE_LINTER_FINDINGS: ReadonlySet<string> = new Set([
  // Services targeting pods deployed by the upstream itzg/minecraft Helm chart.
  "dangling-service:minecraft-tsmc/Service/minecraft-tsmc-livemap",
  "dangling-service:minecraft-tsmc/Service/minecraft-tsmc-status",

  // Non-secret env vars whose upstream names match kube-linter's `.*secret.*` regex
  // (Tailscale K8s Secret names, Woodpecker boolean flag, file path, loopback dummy).
  "env-var-secret:agents/Deployment/agents:tailscale:TS_KUBE_SECRET",
  "env-var-secret:golink/Deployment/golink:tailscale-handover:TS_STATE_SECRET_NAME",
  "env-var-secret:golink/Deployment/golink:tailscale:TS_KUBE_SECRET",
  "env-var-secret:seaweedfs/Deployment/seaweedfs-backup:filer-backup:WEED_SINK_S3_AWS_SECRET_ACCESS_KEY",
  "env-var-secret:woodpecker-ci/Deployment/temporal-maintenance-worker:temporal-maintenance-worker:AWS_SECRET_ACCESS_KEY_FILE",

  // Helm Go template image expressions resolved at release time from Delivery PostgreSQL.
  "latest-tag:delivery/Deployment/delivery:delivery",
  "latest-tag:delivery/Deployment/delivery:migrate",
  "latest-tag:storm-forum/Deployment/storm-forum-web:activities",
  "latest-tag:storm-forum/Deployment/storm-forum-web:assemble",
  "latest-tag:storm-forum/Deployment/storm-forum-web:php",
  "latest-tag:storm-forum/Job/storm-forum-release-{{ required `Delivery requires releaseId` .Values.delivery.releaseId }}:assemble",
  "latest-tag:storm-forum/Job/storm-forum-release-{{ required `Delivery requires releaseId` .Values.delivery.releaseId }}:release",

  // Containers with writable root filesystems (privileged buildkitd, Temporal workers,
  // Woodpecker server/agents/maintenance, and media services).
  "no-read-only-root-fs:buildkitd/Deployment/buildkitd:binfmt",
  "no-read-only-root-fs:buildkitd/Deployment/buildkitd:buildkitd",
  "no-read-only-root-fs:media/Deployment/media-media-files:media-files",
  "no-read-only-root-fs:media/Deployment/media-media-network:media-network",
  "no-read-only-root-fs:media/Deployment/media-seerr:main",
  "no-read-only-root-fs:temporal/Deployment/temporal-delivery-platform-worker:temporal-delivery-platform-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-delivery-worker:temporal-delivery-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-delivery-workflows:temporal-delivery-workflows",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-billing-worker:temporal-billing-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-discord-archive-worker:temporal-discord-archive-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-etcd-backup-worker:temporal-etcd-backup-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-finance-worker:temporal-finance-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-gateway:temporal-gateway",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-glitter-context-worker:temporal-glitter-context-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-home-worker:temporal-home-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-infra-worker:temporal-infra-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-merge-worker:temporal-merge-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-promotion-worker:temporal-promotion-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-renovate-proposal-worker:temporal-renovate-proposal-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-repo-worker:temporal-repo-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-reports-worker:temporal-reports-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-scout-worker:temporal-scout-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-streambot-worker:temporal-streambot-worker",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-ui:temporal-ui",
  "no-read-only-root-fs:temporal/Deployment/temporal-temporal-workflows-candidate:temporal-workflows-candidate",
  "no-read-only-root-fs:temporal/Job/temporal-namespace-init:namespace-init",
  "no-read-only-root-fs:woodpecker-ci/Deployment/temporal-maintenance-worker:copy-kometa-config",
  "no-read-only-root-fs:woodpecker-ci/Deployment/temporal-maintenance-worker:temporal-maintenance-worker",
  "no-read-only-root-fs:woodpecker/Deployment/woodpecker-woodpecker-server:woodpecker-server",

  // BuildKit requires privileged containers for container image builds and binfmt_misc.
  "privilege-escalation-container:buildkitd/Deployment/buildkitd:binfmt",
  "privilege-escalation-container:buildkitd/Deployment/buildkitd:buildkitd",
  "privileged-container:buildkitd/Deployment/buildkitd:binfmt",
  "privileged-container:buildkitd/Deployment/buildkitd:buildkitd",

  // Containers running as root (firewall init containers, buildkitd, agent workers, Woodpecker).
  "run-as-non-root:browser/Deployment/browser:install-browser-firewall",
  "run-as-non-root:buildkitd/Deployment/buildkitd:binfmt",
  "run-as-non-root:buildkitd/Deployment/buildkitd:buildkitd",
  "run-as-non-root:temporal/Deployment/temporal-temporal-promotion-worker:install-provider-firewall",
  "run-as-non-root:temporal/Deployment/temporal-temporal-promotion-worker:temporal-promotion-worker",
  "run-as-non-root:temporal/Deployment/temporal-temporal-renovate-proposal-worker:install-provider-firewall",
  "run-as-non-root:temporal/Deployment/temporal-temporal-renovate-proposal-worker:temporal-renovate-proposal-worker",
  "run-as-non-root:woodpecker/Deployment/woodpecker-woodpecker-server:woodpecker-server",

  // Woodpecker agent pools (native secrets boolean flag + upstream image securityContext).
  ...woodpeckerAgentFindings(),
]);

function reportKey(report: KubeLinterReport): string {
  const { K8sObject: object } = report.Object;
  const namespace =
    object.Namespace === undefined || object.Namespace === ""
      ? "_cluster"
      : object.Namespace;
  const base = `${report.Check}:${namespace}/${object.GroupVersionKind.Kind}/${object.Name}`;
  const message = report.Diagnostic.Message;
  const envMatch = /environment variable (\S+) in container "([^"]+)"/u.exec(
    message,
  );
  if (envMatch?.[1] !== undefined && envMatch[2] !== undefined) {
    return `${base}:${envMatch[2]}:${envMatch[1]}`;
  }
  const containerMatch = /container "([^"]+)"/u.exec(message);
  if (containerMatch?.[1] !== undefined) {
    return `${base}:${containerMatch[1]}`;
  }
  return base;
}

type EvaluationResult = {
  unexpected: readonly { key: string; report: KubeLinterReport }[];
  stale: readonly string[];
  matchedCount: number;
};

function evaluateFindings(
  reports: readonly KubeLinterReport[],
  allowlist: ReadonlySet<string>,
): EvaluationResult {
  const seen = new Map<string, KubeLinterReport>();
  for (const report of reports) {
    const key = reportKey(report);
    if (!seen.has(key)) {
      seen.set(key, report);
    }
  }

  const unexpected: { key: string; report: KubeLinterReport }[] = [];
  let matchedCount = 0;
  for (const [key, report] of [...seen.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (allowlist.has(key)) {
      matchedCount += 1;
    } else {
      unexpected.push({ key, report });
    }
  }

  const stale = [...allowlist]
    .filter((key) => !seen.has(key))
    .sort((a, b) => a.localeCompare(b));

  return { unexpected, stale, matchedCount };
}

function runKubeLinter(configPath: string, targets: readonly string[]) {
  const result = Bun.spawnSync(
    [
      "kube-linter",
      "lint",
      "--config",
      configPath,
      "--format",
      "json",
      ...targets,
    ],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const stdout = result.stdout.toString().trim();
  const stderr = result.stderr.toString().trim();
  // kube-linter exits 0 when clean, 1 when lint findings exist. Any other exit
  // code or missing JSON output indicates a configuration or invocation error.
  if (result.exitCode !== 0 && result.exitCode !== 1) {
    throw new Error(
      `kube-linter exited with code ${String(result.exitCode)}: ${stderr || stdout}`,
    );
  }
  if (stdout.length === 0) {
    throw new Error(
      `kube-linter produced no JSON output (exit ${String(result.exitCode)}): ${stderr}`,
    );
  }
  const parsed = KubeLinterOutputSchema.parse(JSON.parse(stdout));
  return {
    checksCount: parsed.Checks?.length ?? 0,
    reports: parsed.Reports ?? [],
  };
}

function reportEvaluationFailures(evaluation: EvaluationResult): void {
  if (evaluation.unexpected.length > 0) {
    console.error(
      `kube-linter: ${evaluation.unexpected.length.toString()} unexpected violation(s):`,
    );
    for (const { key, report } of evaluation.unexpected) {
      const remediation =
        report.Remediation === undefined ? "" : ` (${report.Remediation})`;
      console.error(`  - ${key}: ${report.Diagnostic.Message}${remediation}`);
    }
  }
  if (evaluation.stale.length > 0) {
    console.error(
      `kube-linter: ${evaluation.stale.length.toString()} stale allowlist entry/entries (delete from KNOWN_KUBE_LINTER_FINDINGS in packages/homelab/scripts/check-kube-linter.ts):`,
    );
    for (const key of evaluation.stale) {
      console.error(`  - ${key}`);
    }
  }
}

async function discoverDistManifests(homelabRoot: string): Promise<string[]> {
  const distDir = path.join(homelabRoot, "src/cdk8s/dist");
  const entries = await readdir(distDir);
  const manifests = entries
    .filter((entry) => entry.endsWith(".k8s.yaml"))
    .sort((a, b) => a.localeCompare(b))
    .map((entry) => path.join(distDir, entry));
  if (manifests.length === 0) {
    throw new Error(
      `no synthesized manifests in ${distDir}; build @homelab/cdk8s first`,
    );
  }
  return manifests;
}

async function main(): Promise<void> {
  const root = import.meta.dir.replace(/\/scripts$/u, "");
  const configPath = path.join(root, ".kube-linter.yaml");
  const explicitTargets = process.argv.slice(2);
  const manifests =
    explicitTargets.length > 0
      ? explicitTargets
      : await discoverDistManifests(root);
  const allowlist =
    explicitTargets.length > 0 ? new Set<string>() : KNOWN_KUBE_LINTER_FINDINGS;

  const run = runKubeLinter(configPath, manifests);
  const evaluation = evaluateFindings(run.reports, allowlist);

  if (evaluation.unexpected.length > 0 || evaluation.stale.length > 0) {
    reportEvaluationFailures(evaluation);
    process.exit(1);
  }

  console.log(
    `kube-linter: validated ${manifests.length.toString()} manifest(s) across ${run.checksCount.toString()} enabled check(s) (0 unexpected violations, ${evaluation.matchedCount.toString()} ratcheted debt entries)`,
  );
}

if (import.meta.main) {
  await main();
}
