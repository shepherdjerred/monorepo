#!/usr/bin/env bun
/**
 * Smoke test for the temporal-worker image.
 *
 * Two assertions, both required to pass:
 *
 * 1. Boot: the worker's first real action is `NativeConnection.connect({ address })`
 *    against TEMPORAL_ADDRESS (default localhost:7233). No Temporal server runs in
 *    the smoke, so the worker boots (installs runtime, inits Bugsink/tracing/metrics,
 *    logs "Connecting to Temporal server") and then fails to connect. Success =
 *    the worker reached the connect attempt and failed with a connection error
 *    (proves the image boots and the worker bundle loads).
 *
 * 2. CLIs: every operator CLI the scheduled workflows shell out to must be on
 *    PATH and runnable inside the image. Each CLI is exec'd with its cheapest
 *    no-credential invocation; a missing/broken binary fails the smoke. The list
 *    mirrors REQUIRED_AUDIT_BINARIES in src/activities/homelab/homelab-audit-preflight.ts.
 *    Claude and Codex are package-local SDKs and are covered by typecheck/tests.
 *
 * Dependency-free: Bun.spawn only. Always removes the container, exits non-zero
 * on failure.
 */
const IMAGE = "temporal-worker:dev";
const CONTAINER = `smoke-temporal-worker-${String(process.pid)}`;

// Each entry is the cheapest invocation that proves the binary is installed and
// runnable without credentials or network. All exit 0 on success.
const CLI_CHECKS: readonly { name: string; args: readonly string[] }[] = [
  { name: "node", args: ["node", "--version"] },
  { name: "gh", args: ["gh", "--version"] },
  { name: "git-lfs", args: ["git-lfs", "--version"] },
  { name: "kubectl", args: ["kubectl", "version", "--client"] },
  { name: "talosctl", args: ["talosctl", "version", "--client"] },
  { name: "tofu", args: ["tofu", "version"] },
  { name: "argocd", args: ["argocd", "version", "--client"] },
  { name: "aws", args: ["aws", "--version"] },
  { name: "velero", args: ["velero", "version", "--client-only"] },
  { name: "woodpecker-cli", args: ["woodpecker-cli", "--version"] },
  { name: "temporal", args: ["temporal", "--version"] },
  { name: "gcx", args: ["gcx", "--version"] },
  { name: "iptables", args: ["iptables", "--version"] },
  { name: "ip6tables", args: ["ip6tables", "--version"] },
  { name: "setpriv", args: ["setpriv", "--version"] },
  { name: "pkill", args: ["pkill", "--version"] },
  { name: "pgrep", args: ["pgrep", "--version"] },
  { name: "bwrap", args: ["bwrap", "--version"] },
  { name: "socat", args: ["socat", "-V"] },
  { name: "tini", args: ["tini", "--version"] },
  {
    name: "temporal-workflow-worker",
    args: ["/usr/local/bin/temporal-workflow-worker", "--smoke"],
  },
  {
    name: "temporal-worker",
    args: [
      "/usr/local/bin/temporal-worker",
      "--smoke",
      "--check-codex-launcher",
    ],
  },
  { name: "toolkit", args: ["toolkit", "--version"] },
  { name: "toolkit gh", args: ["toolkit", "gh", "--version"] },
  {
    name: "toolkit woodpecker",
    args: ["toolkit", "woodpecker", "--version"],
  },
  { name: "toolkit grafana", args: ["toolkit", "grafana", "--version"] },
  { name: "toolkit prom", args: ["toolkit", "prom", "--help"] },
  { name: "toolkit loki", args: ["toolkit", "loki", "--help"] },
  { name: "toolkit tempo", args: ["toolkit", "tempo", "--help"] },
  {
    name: "toolkit temporal",
    args: ["toolkit", "temporal", "--version"],
  },
  {
    name: "toolkit argocd",
    args: ["toolkit", "argocd", "version", "--client"],
  },
  { name: "uv", args: ["uv", "--version"] },
  { name: "trivy", args: ["trivy", "version"] },
  { name: "lychee", args: ["lychee", "--version"] },
  { name: "kometa", args: ["kometa", "--help"] },
  // Postgres server binaries: the data-dragon bot clone runs scout-backend
  // tests, which boot a local Postgres (ensureDevPostgres). check:rehearsal
  // runs on mise-equipped agents and cannot detect these missing from the
  // image — this smoke is the only gate that proves the image has them.
  { name: "pg_isready", args: ["pg_isready", "--version"] },
  { name: "psql", args: ["psql", "--version"] },
  { name: "postgres", args: ["postgres", "--version"] },
  { name: "initdb", args: ["initdb", "--version"] },
  { name: "pg_ctl", args: ["pg_ctl", "--version"] },
  { name: "createdb", args: ["createdb", "--version"] },
];
// Reaching this log line proves the worker booted through runtime install,
// Bugsink, tracing, and the metrics server, and is attempting the connection.
const BOOT_LOG = "Connecting to Temporal server";
const EXPECTED_FAILURE = [
  "connection refused",
  "connect",
  "econnrefused",
  "transport error",
  "failed to connect",
  "tcp connect error",
  "deadline",
];
const TIMEOUT_MS = 60_000;

async function sh(cmd: string[]): Promise<{ code: number; stdout: string }> {
  const proc = Bun.spawn(cmd, {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  return { code, stdout: `${stdout}${stderr}` };
}

async function removeContainer(): Promise<void> {
  await sh(["docker", "rm", "-f", CONTAINER]);
}

/**
 * Assert every operator CLI is present + runnable in the image. Runs each check
 * in a throwaway `docker run --rm` (no worker boot needed — these are pure
 * binary-liveness probes). Fails with every missing/broken CLI listed at once.
 */
async function checkClis(): Promise<void> {
  const failures: string[] = [];
  for (const check of CLI_CHECKS) {
    const [entrypoint, ...cliArgs] = check.args;
    if (entrypoint === undefined) {
      throw new Error(`CLI check "${check.name}" has an empty args list`);
    }
    const result = await sh([
      "docker",
      "run",
      "--rm",
      "--entrypoint",
      entrypoint,
      IMAGE,
      ...cliArgs,
    ]);
    if (result.code !== 0) {
      failures.push(
        `  ${check.name} (\`${check.args.join(" ")}\`) exited ${String(
          result.code,
        )}:\n${result.stdout.trim()}`,
      );
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Smoke test failed: ${String(failures.length)} CLI check(s) failed:\n${failures.join("\n")}`,
    );
  }
  console.error(
    `CLI checks passed: all ${String(CLI_CHECKS.length)} operator CLIs present and runnable.`,
  );
}

async function main(): Promise<void> {
  await removeContainer();

  // Cheap binary-liveness gate first — fails fast if the image is missing a CLI
  // before we spend ~60s waiting on the worker boot sequence.
  await checkClis();

  // Unreachable address so connect fails fast and deterministically rather than
  // hanging on the default localhost:7233.
  const run = await sh([
    "docker",
    "run",
    "-d",
    "--name",
    CONTAINER,
    "-e",
    "TEMPORAL_ADDRESS=127.0.0.1:7233",
    "-e",
    "TEMPORAL_NAMESPACE=prod",
    "-e",
    "TEMPORAL_WORKER_ROLE=control",
    // The control role resolves feature flags at startup and refuses to boot
    // without an explicit mode. There is no Flags service to reach from a smoke
    // container, and this harness asserts the worker boots and then fails on
    // Temporal — not how flags resolve — so it runs on call-site defaults.
    "-e",
    "FEATURE_FLAGS_MODE=disabled",
    "-e",
    "ERRORS_DSN=",
    "-e",
    "BUGSINK_DSN=",
    IMAGE,
  ]);
  if (run.code !== 0) {
    throw new Error(
      `docker run failed (exit ${String(run.code)}):\n${run.stdout}`,
    );
  }

  const deadline = Date.now() + TIMEOUT_MS;
  let sawBoot = false;
  while (Date.now() < deadline) {
    const logs = await sh(["docker", "logs", CONTAINER]);
    const lower = logs.stdout.toLowerCase();
    if (logs.stdout.includes(BOOT_LOG)) sawBoot = true;
    if (sawBoot && EXPECTED_FAILURE.some((p) => lower.includes(p))) {
      console.error(
        "Smoke test passed: worker booted and failed to connect to Temporal as expected.",
      );
      return;
    }
    const state = await sh([
      "docker",
      "inspect",
      "-f",
      "{{.State.Running}}",
      CONTAINER,
    ]);
    if (state.stdout.trim() === "false") {
      // Container exited — pass if it booted and hit a connection error.
      if (sawBoot && EXPECTED_FAILURE.some((p) => lower.includes(p))) {
        console.error(
          "Smoke test passed: worker exited on the expected Temporal connection error.",
        );
        return;
      }
      throw new Error(
        `Smoke test failed: container exited without a booted+connect-failure sequence.\n\nLogs:\n${logs.stdout}`,
      );
    }
    await Bun.sleep(1500);
  }

  const logs = await sh(["docker", "logs", CONTAINER]);
  throw new Error(
    `Smoke test failed: did not observe boot + connection failure within ${String(
      TIMEOUT_MS / 1000,
    )}s (sawBoot=${String(sawBoot)}).\n\nLogs:\n${logs.stdout}`,
  );
}

// Async IIFE instead of top-level await: these package tsconfigs
// (CommonJS/Node16 module) reject TLA (same pattern as ensure-ha-schema.ts).
void (async () => {
  try {
    await main();
  } finally {
    await removeContainer();
  }
})();
