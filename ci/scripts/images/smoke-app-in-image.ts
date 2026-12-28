#!/usr/bin/env bun

/**
 * Runs production-image smoke assertions inside a BuildKit solve.
 *
 * This deliberately has no Docker client dependency: every command executes
 * in the image filesystem that will be pushed. Package-local Docker wrappers
 * continue to provide the same checks for developers, while CI invokes this
 * file from each Dockerfile's `smoke` target. Keep it standalone so stages
 * can copy just this entrypoint.
 */

type SmokeResult = Readonly<{ exitCode: number; output: string }>;
type SmokeCommand = Readonly<{ command: string; env: Record<string, string> }>;

async function runShell(
  command: string,
  env: Record<string, string>,
): Promise<SmokeResult> {
  const process = Bun.spawn(["sh", "-c", command], {
    cwd: "/app",
    env: { ...Bun.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  return { exitCode, output: `${stdout}\n${stderr}` };
}

const discordAuthPattern =
  "TokenInvalid|401|Unauthorized|Invalid token|An invalid token was provided|code 4004";

function backgroundProbeSmoke(
  packageDir: string,
  entry: string,
  probeScript: string,
): string {
  const logFile = `/tmp/${packageDir}-smoke.log`;
  return [
    "set -eu",
    `cd /app/packages/${packageDir}`,
    `bun ${entry} >${logFile} 2>&1 &`,
    "pid=$!",
    "trap 'if kill -0 $pid; then kill $pid; wait $pid || test $? -eq 143; fi' EXIT",
    "for _ in $(seq 1 30); do",
    `  if bun -e '${probeScript}'; then exit 0; fi`,
    `  if ! kill -0 $pid; then cat ${logFile}; exit 1; fi`,
    "  sleep 1",
    "done",
    `cat ${logFile}`,
    "exit 1",
  ].join("\n");
}

/** Probe the health endpoint, browser route and linked JavaScript asset. */
function spaProbeSmoke(
  packageDir: string,
  port: number,
  pagePath = "/",
): string {
  const origin = `http://127.0.0.1:${String(port)}`;
  const probe = String.raw`const health = await fetch("${origin}/healthz"); const page = await fetch("${origin}${pagePath}"); const html = await page.text(); if (!health.ok || !page.ok || !html.includes("<div id=\"root\"></div>")) process.exit(1); const asset = html.match(/src="([^"]+\.js)"/u)?.[1]; if (!asset || !(await fetch(new URL(asset, page.url))).ok) process.exit(1);`;
  return backgroundProbeSmoke(packageDir, "src/server/index.ts", probe);
}

// Unreachable on purpose: services that require a database start without one.
const SMOKE_POSTGRES = "postgresql://smoke:smoke@127.0.0.1:15432/";

const TEST_MODE = { ENVIRONMENT: "test", FEATURE_FLAGS_MODE: "disabled" };

function localEnv(
  port: number,
  extra: Record<string, string> = {},
): Record<string, string> {
  return { HOST: "127.0.0.1", PORT: String(port), ...extra };
}

function healthProbeSmoke(packageDir: string, port: number): string {
  const probe = `const health = await fetch("http://127.0.0.1:${String(port)}/healthz"); if (!health.ok) process.exit(1);`;
  return backgroundProbeSmoke(packageDir, "src/index.ts", probe);
}

const commands: Record<string, SmokeCommand> = {
  delivery: {
    command: [
      "set -eu",
      "cd /app/packages/delivery",
      spaProbeSmoke("delivery", 17_353),
    ].join("\n"),
    env: localEnv(17_353, {
      DATABASE_URL: `${SMOKE_POSTGRES}delivery`,
      ...TEST_MODE,
      PUBLIC_ORIGIN: "http://127.0.0.1:17353",
    }),
  },
  golink: {
    command: spaProbeSmoke("golink", 17_352),
    env: localEnv(17_352, {
      DATABASE_URL: `${SMOKE_POSTGRES}golink`,
      ...TEST_MODE,
    }),
  },
  media: {
    command:
      'export PATH="$(pg_config --bindir):$PATH"\ncd /app/packages/media\nbun scripts/image-smoke.ts',
    env: {},
  },
  "storm-forum": {
    command:
      "cd /opt/storm-forum && bun scripts/runtime-smoke.ts && php-fpm --test --nodaemonize --force-stderr --fpm-config /usr/local/etc/php-fpm.conf",
    env: {},
  },
  "woodpecker-config-extension": {
    command: [
      "set -eu",
      "cd /app/packages/woodpecker-config-extension",
      `bun -e 'const service = (await import("./src/index.ts")).default; const url = new URL("/healthz", process.env.WOODPECKER_URL); const response = await service.fetch(new Request(url.href)); if (response.status !== 200 || (await response.text()) !== "ok") throw new Error("config extension health check failed");'`,
    ].join("\n"),
    env: {
      WOODPECKER_URL: "https://woodpecker.sjer.red",
      CI_REPO_SLUG: "monorepo",
      CI_GATE_IMAGE: `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"0".repeat(64)}`,
      FEATURE_FLAGS_MODE: "disabled",
      WOODPECKER_API_TOKEN: "smoke-test-token",
      GITHUB_APPROVAL_READ_TOKEN: "smoke-test-approval-token",
    },
  },
  "alert-dashboard": {
    command: [
      "set -eu",
      // The server deliberately stays in the package directory so Bun resolves
      // the isolated-linker dependency tree for this workspace. Like delivery,
      // golink, tracker, artifacts, and agents, the smoke boots without a live
      // Postgres instance (the Dockerfile already verified `prisma --version`
      // as uid 1000) and probes the built UI, stylesheet, and font assets.
      "cd /app/packages/alert-dashboard",
      "bun src/server/index.ts >/tmp/alert-dashboard-smoke.log 2>&1 &",
      "pid=$!",
      "trap 'if kill -0 $pid; then kill $pid; if wait $pid; then :; else cleanup_status=$?; [ $cleanup_status -eq 143 ] || exit $cleanup_status; fi; fi' EXIT",
      "for _ in $(seq 1 30); do",
      "  if grep -Fq 'alert_dashboard_started' /tmp/alert-dashboard-smoke.log; then",
      String.raw`    bun -e 'const response = await fetch("http://127.0.0.1:17341/"); const body = await response.text(); if (!response.ok || !body.includes("<div id=\"root\"></div>")) throw new Error("alert dashboard UI was not served"); const base = "http://127.0.0.1:17341"; const sheetPaths = [...body.matchAll(/href="(\/assets\/[^"]+\.css)"/gu)].map((match) => match[1]); if (sheetPaths.length === 0) throw new Error("alert dashboard stylesheet was not linked"); const sheets = await Promise.all(sheetPaths.map(async (sheetPath) => { const sheet = await fetch(base + sheetPath); if (!sheet.ok) throw new Error("alert dashboard stylesheet was not served: " + sheetPath); return sheet.text(); })); const fontPath = sheets.map((css) => /\/assets\/BerkeleyMono-Regular-[\w-]+\.woff2/u.exec(css)?.[0]).find((match) => match !== undefined); if (fontPath === undefined) throw new Error("alert dashboard stylesheet does not reference Berkeley Mono"); const font = await fetch(base + fontPath); const bytes = new Uint8Array(await font.arrayBuffer()); if (!font.ok || !font.headers.get("content-type")?.includes("font/woff2") || String.fromCodePoint(...bytes.slice(0, 4)) !== "wOF2") throw new Error("alert dashboard font was not served")'`,
      "    exit 0",
      "  fi",
      "  if ! kill -0 $pid; then cat /tmp/alert-dashboard-smoke.log; exit 1; fi",
      "  sleep 1",
      "done",
      "cat /tmp/alert-dashboard-smoke.log",
      "exit 1",
    ].join("\n"),
    env: localEnv(17_341, {
      ALERTMANAGER_URL: "http://127.0.0.1:19093",
      ALERT_DASHBOARD_WEBHOOK_TOKEN:
        "smoke-test-token-with-at-least-32-characters",
      // Required at boot; nothing listens there, and Hub serves its UI while
      // /readyz reports the unreachable PostgreSQL instances.
      DATABASE_URL:
        "postgresql://smoke:smoke@127.0.0.1:15470/alert_dashboard_db",
      FEATURE_FLAGS_MODE: "disabled",
      GRAFANA_API_KEY: "smoke-viewer-token",
      GRAFANA_URL: "http://127.0.0.1:13000",
      // Required at boot; nothing listens there, and Hub serves its pages
      // while /readyz/incidents reports the unreachable database.
      INCIDENTS_DATABASE_URL:
        "postgresql://smoke:smoke@127.0.0.1:15471/incidents",
      // Required at boot, like incidents; /readyz/security reports it down.
      SECURITY_DATABASE_URL:
        "postgresql://smoke:smoke@127.0.0.1:15472/security_db",
      OPS_INGEST_TOKEN: "smoke-ops-ingest-token-with-at-least-32-characters",
      MAIL_API_TOKEN: "smoke-mail-api-token",
      MAIL_API_URL: "http://127.0.0.1:17371",
      PROMETHEUS_URL: "http://127.0.0.1:19090",
    }),
  },
  tracker: {
    command: spaProbeSmoke("tracker", 17_351, "/issues/AI-1"),
    env: localEnv(17_351, {
      DATABASE_URL: `${SMOKE_POSTGRES}tracker`,
      ...TEST_MODE,
      S3_ENDPOINT: "http://127.0.0.1:18333",
      S3_BUCKET: "tracker-smoke",
      AWS_ACCESS_KEY_ID: "smoke",
      AWS_SECRET_ACCESS_KEY: "smoke",
    }),
  },
  "storm-brain": {
    command: backgroundProbeSmoke(
      "storm-brain",
      "src/index.ts",
      'const app = await fetch("http://127.0.0.1:18794/readyz"); const metrics = await fetch("http://127.0.0.1:18795/metrics"); if (!app.ok || !metrics.ok || !(await metrics.text()).includes("storm_brain_requests_total")) process.exit(1);',
    ),
    env: {
      FEATURE_FLAGS_MODE: "disabled",
      METRICS_PORT: "18795",
      OPENAI_API_KEY: "smoke-dummy",
      STORM_BRAIN_BEARER_TOKEN: "smoke-brain-token-that-is-long-enough",
      PORT: "18794",
    },
  },
  "starlight-karma-bot": {
    command: [
      "set -eu",
      "mkdir -p /tmp/smoke-data",
      "cd /app/packages/starlight-karma-bot",
      // Apply migrations against an empty volume, then run a real query. Both
      // execute as uid 1000 over the root-owned node_modules tree, which is
      // where the Prisma engines EACCES crash-loop (#1682) surfaced. Booting
      // only far enough to fail Discord auth would not touch the database at
      // all, so an image that cannot create or query its schema used to pass.
      // Production runs FEATURE_FLAGS_MODE=flags, which the build sandbox cannot
      // reach, so the boot below runs `disabled` rather than racing a network
      // timeout. Import the facade explicitly instead: its index statically
      // pulls in FlagsProvider and @openfeature/server-sdk, so this still
      // proves the whole flag path survives a production-only install.
      `bun -e 'await import("@shepherdjerred/feature-flags");'`,
      "bun scripts/migrate.ts",
      `bun -e 'import { prisma, disconnectPrisma } from "#src/db/index.ts";` +
        ` const n = await prisma.karma.count();` +
        ` if (n !== 0) { throw new Error("expected an empty smoke database, got " + String(n)); }` +
        ` console.log("smoke: prisma query ok"); await disconnectPrisma();'`,
      "set +e",
      'output="$(timeout 30s bun scripts/start.ts 2>&1)"',
      "status=$?",
      String.raw`printf '%s\n' "$output"`,
      String.raw`[ "$status" -eq 0 ] || printf "%s\n" "$output" | grep -iE "` +
        discordAuthPattern +
        '"',
    ].join("\n"),
    env: {
      DISCORD_TOKEN: "smoke-test-dummy",
      APPLICATION_ID: "000000000000000000",
      DATA_DIR: "/tmp/smoke-data",
      DATABASE_PATH: "/tmp/smoke-data/karma.db",
      FEATURE_FLAGS_MODE: "disabled",
    },
  },
  streambot: {
    // The real-ffmpeg integration suite is NOT run here. This harness also runs
    // against the pushed digest, which carries no development dependencies and
    // therefore no Vitest; the suite runs in the streambot Dockerfile's `smoke`
    // stage, which restores the development tree over the same runtime rootfs.
    command: [
      "set -eu",
      "mkdir -p /tmp/videos",
      "mkdir -p /tmp/state",
      "cd /app/packages/streambot",
      "ffmpeg -version >/dev/null",
      "/usr/local/bin/yt-dlp --version >/dev/null",
      "set +e",
      'output="$(timeout 30s bun run src/index.ts 2>&1)"',
      "status=$?",
      String.raw`printf '%s\n' "$output"`,
      String.raw`[ "$status" -eq 124 ] || printf "%s\n" "$output" | grep -iE "` +
        discordAuthPattern +
        '"',
    ].join("\n"),
    env: {
      BOT_TOKEN: "smoke-test-dummy",
      USER_TOKENS: "smoke-test-dummy",
      ADMIN_IDS: "000000000000000000",
      VIDEOS_DIR: "/tmp/videos",
      STATE_DIR: "/tmp/state",
      FEATURE_FLAGS_MODE: "disabled",
      // Smoke has no analytics destination and still reaches Discord auth.
      USAGE_ANALYTICS_ENABLED: "false",
    },
  },
  "tasknotes-server": {
    command: [
      "set -eu",
      "cd /app",
      "test -s packages/tasknotes-web/dist/index.html",
      "bun packages/tasknotes-server/src/index.ts >/tmp/tasknotes-smoke.log 2>&1 &",
      "pid=$!",
      "trap 'if kill -0 $pid; then kill $pid; if wait $pid; then :; else cleanup_status=$?; [ $cleanup_status -eq 143 ] || exit $cleanup_status; fi; fi' EXIT",
      "for _ in $(seq 1 30); do",
      "  if grep -Fq 'TaskNotes server listening on 127.0.0.1:18789' /tmp/tasknotes-smoke.log; then exit 0; fi",
      "  if ! kill -0 $pid; then cat /tmp/tasknotes-smoke.log; exit 1; fi",
      "  sleep 1",
      "done",
      "cat /tmp/tasknotes-smoke.log",
      "exit 1",
    ].join("\n"),
    env: {
      DATABASE_URL: "postgresql://smoke:smoke@127.0.0.1:15432/tasknotes",
      AUTH_TOKEN: "smoke-test-token",
      PORT: "18789",
    },
  },
  "temporal-worker": {
    command: [
      "set -eu",
      "cd /app/packages/temporal",
      "gh --version",
      `bun -e 'await import("@openai/codex-sdk");'`,
      `bun -e 'const recipe = await import("./scripts/jobs/control-plane.ts"); if (typeof recipe.run !== "function") throw new Error("Control-plane recipe runtime closure is incomplete");'`,
      `bun -e 'const guard = await import("./src/lib/delivery/credential-prune.ts"); if (typeof guard.credentialSyncPrunes !== "function") throw new Error("Credential retirement runtime closure is incomplete");'`,
      // Verify both workflow bundles compile through @swc/core under uid 1000
      // using bun's 0700 /home/bun cache root (Kubernetes emptyDir /tmp lacks
      // the sticky bit and triggers ERR_SWC_NATIVE_CACHE if HOME=/tmp).
      `HOME=/home/bun bun -e 'import { bundleWorkflowCode } from "@temporalio/worker"; for (const workflowsPath of ["/app/packages/temporal/src/workflows/index.ts", "/app/packages/temporal/src/workflows/delivery.ts"]) { const bundle = await bundleWorkflowCode({ workflowsPath }); if (bundle.code.length === 0) throw new Error("Empty workflow bundle: " + workflowsPath); }'`,
      "kubectl version --client",
      "talosctl version --client",
      "tofu version",
      "argocd version --client",
      "velero version --client-only",
      "woodpecker-cli --version",
      "temporal --version",
      "iptables --version",
      "ip6tables --version",
      "setpriv --version",
      "pkill --version && pgrep --version",
      "bwrap --version",
      "socat -V",
      "tini --version",
      "toolkit --version",
      "toolkit woodpecker --version",
      "gcx --version",
      "set +e",
      // With no server the worker waits out the outage with the startup
      // backoff instead of exiting, so the smoke stops it with `timeout` (124)
      // once the first refused attempt has been logged as a retry.
      // It starts under tini, as deployed. The role is set only here, because
      // the worker refuses to start if a child can see it in a parent process.
      'output="$(timeout 45s /usr/bin/env TEMPORAL_WORKER_ROLE=control /usr/bin/tini -s -- bun src/worker.ts 2>&1)"',
      "status=$?",
      String.raw`printf '%s\n' "$output"`,
      String.raw`[ "$status" -eq 124 ] && printf "%s\n" "$output" | grep -F "Connecting to Temporal server" && printf "%s\n" "$output" | grep -F "Temporal server unreachable at startup; retrying" && printf "%s\n" "$output" | grep -iE "connection refused|tcp connect error"`,
    ].join("\n"),
    env: {
      TEMPORAL_ADDRESS: "127.0.0.1:7233",
      TEMPORAL_NAMESPACE: "prod",
      // BuildKit may reuse the smoke network namespace while another image
      // target is probing its worker. Ephemeral ports still exercise both
      // exporters without making the image smoke depend on host port state;
      // the deployed 9464/9465 service ports are asserted by homelab tests.
      TEMPORAL_METRICS_ADDRESS: "127.0.0.1:0",
      APP_METRICS_PORT: "0",
      ERRORS_DSN: "",
      BUGSINK_DSN: "",
      // main() calls initializeCallGraphTracing() -> initFeatureFlags()
      // before it ever gets to "Connecting to Temporal server", and that has
      // no default mode on purpose (see FEATURE_FLAGS_MODE's own error
      // message). Matches the "disabled" value every other smoke target
      // that reaches feature-flag init already sets.
      FEATURE_FLAGS_MODE: "disabled",
    },
  },
  "scout-for-lol": {
    command: [
      "set -eu",
      "cd /app/packages/scout-for-lol/packages/backend",
      // BuildKit can reuse a smoke network namespace while another image is
      // probing its worker. Reserve an ephemeral port for this invocation so
      // a concurrent Scout smoke cannot collide with the fixed HTTP port.
      `http_port="$(bun -e 'const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }); console.log(listener.port); listener.stop();')"`,
      'export PORT="$http_port"',
      // Throwaway Postgres inside the smoke stage (apt postgresql). Resolve
      // the installed major version through pg_config; Debian's package
      // version is independent of the runtime image's base distribution.
      // BuildKit can share a network namespace between concurrent smoke
      // stages, so keep Postgres off TCP entirely. The Unix socket lives in
      // this stage's isolated filesystem and cannot collide with another
      // image build.
      'postgres_bin="$(pg_config --bindir)"',
      '"$postgres_bin/initdb" -D /tmp/smoke-pg -U postgres --auth=trust --no-locale >/dev/null',
      'if ! "$postgres_bin/pg_ctl" -D /tmp/smoke-pg -w -t 30 -l /tmp/smoke-pg.log -o "-c listen_addresses= -c unix_socket_directories=/tmp" start; then cat /tmp/smoke-pg.log; exit 1; fi',
      // A fresh database needs only its migrations; exercise the ordinary
      // image startup path, which re-runs them, against it.
      "bun x --no-install prisma migrate deploy",
      "set +e",
      'output="$(timeout 45s sh -c "bun x --no-install prisma migrate deploy && bun x --no-install prisma migrate status && bun run src/index.ts" 2>&1)"',
      "status=$?",
      String.raw`printf '%s\n' "$output"`,
      String.raw`printf '%s\n' "$output" | grep -Fq "Database schema is up to date!" || { echo "database readiness failed"; exit 1; }`,
      String.raw`printf '%s\n' "$output" | grep -Fq "HTTP server started" || { echo "backend did not reach HTTP startup"; exit 1; }`,
      String.raw`[ "$status" -eq 0 ] || [ "$status" -eq 124 ] || printf "%s\n" "$output" | grep -iE "` +
        discordAuthPattern +
        '"',
    ].join("\n"),
    env: {
      DISCORD_TOKEN: "smoke-test-dummy",
      APPLICATION_ID: "000000000000000000",
      RIOT_API_KEY: "smoke-test-dummy",
      TEMPORAL_NAMESPACE: "dev",
      FEATURE_FLAGS_MODE: "disabled",
      DATABASE_URL: "postgres://postgres@localhost/postgres?host=/tmp",
      // The gatewayless runtime role: the image must reach HTTP startup with a
      // dummy Discord token, which it can only do without a shard. The lake
      // fold is skipped for the same reason — there is no published build and
      // no S3 bucket in the smoke container to rebuild one from.
      SCOUT_RUNTIME_ROLE: "application",
      SCOUT_DEV_SKIP_REPORT_LAKE_FOLD: "true",
      REPORT_LAKE_DIR: "/tmp/report-lake",
      // Migration validation requires PORT. Zero records that the command
      // above selects an ephemeral port before starting the application.
      PORT: "0",
    },
  },
  arcade: {
    command: "cd /app/packages/arcade && bun packages/backend/src/smoke.ts",
    env: {},
  },
  flags: {
    command: healthProbeSmoke("flags", 17_360),
    env: localEnv(17_360),
  },
  "storm-stats": {
    command: backgroundProbeSmoke(
      "storm-stats",
      "src/index.ts",
      String.raw`const contract = await Bun.file("./contracts/ingest-v1.json").json(); const health = await fetch("http://127.0.0.1:17420/healthz"); const page = await fetch("http://127.0.0.1:17420/"); const html = await page.text(); if (!health.ok || !page.ok || !/<div\b[^>]*\sid="root"(?=[\s>])[^>]*>\s*<\/div>/u.test(html)) process.exit(1); const asset = html.match(/src="([^"]+\.js)"/u)?.[1]; if (!asset || !(await fetch(new URL(asset, page.url))).ok) process.exit(1); const viewerRes = await fetch("http://127.0.0.1:17421/api/v1/viewer"); if (!viewerRes.ok || (await viewerRes.json()).role !== "staff") process.exit(1); const staffOnPublic = await fetch("http://127.0.0.1:17420/api/staff/network"); if (staffOnPublic.status !== 404 || !(staffOnPublic.headers.get("content-type") ?? "").includes("application/json")) process.exit(1); const ingestRes = await fetch("http://127.0.0.1:17422/api/v1/ingest", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer smoke-storm-stats-ingest-token-0000" }, body: JSON.stringify({ schemaVersion: contract.schemaVersion, batchId: "00000000-0000-4000-8000-000000000001", serverName: "The Storm", sentAt: "2026-11-22T19:00:00Z", events: [{ type: "connection_bounce", eventId: "00000000-0000-4000-8000-000000000002", occurredAt: "2026-11-22T19:00:00Z", playerUuid: null, playerName: "SmokeProbe", category: "maintenance", reason: "smoke test", joinAddress: "ts-mc.net" }], playerSnapshots: [], serverSnapshot: null, domainSnapshots: null }) }); if (!ingestRes.ok || (await ingestRes.json()).acceptedEvents !== 1) process.exit(1);`,
    ),
    env: localEnv(17_420, {
      STORM_STATS_ADMIN_PORT: "17421",
      STORM_STATS_INGEST_PORT: "17422",
      STORM_STATS_INGEST_TOKEN: "smoke-storm-stats-ingest-token-0000",
      STORM_STATS_DATABASE_PATH: "/tmp/storm-stats-smoke.sqlite",
      FEATURE_FLAGS_MODE: "disabled",
    }),
  },
  mail: {
    command: "cd /app/packages/mail && bun src/smoke.ts",
    env: {},
  },
  feeds: {
    command: "cd /app/packages/feeds && bun src/smoke.ts",
    env: {},
  },
  charts: {
    command: "/usr/local/bin/charts --smoke",
    env: {},
  },
  "ci-cache": {
    command: "/usr/local/bin/ci-cache --smoke",
    env: {},
  },
  errors: {
    command: backgroundProbeSmoke(
      "errors",
      "src/index.ts",
      String.raw`const health = await fetch("http://127.0.0.1:17370/healthz"); const ready = await fetch("http://127.0.0.1:17370/readyz"); const page = await fetch("http://127.0.0.1:17370/"); const html = await page.text(); if (health.status !== 200 || ready.status !== 200 || page.status !== 200 || !html.includes("<div id=\"root\"></div>")) process.exit(1); const asset = html.match(/src="([^"]+\.js)"/u)?.[1]; if (!asset || (await fetch(new URL(asset, page.url))).status !== 200) process.exit(1); const ingestHealth = await fetch("http://127.0.0.1:17371/healthz"); if (ingestHealth.status !== 200) process.exit(1); const adminOnIngest = await fetch("http://127.0.0.1:17371/api/v1/projects"); if (adminOnIngest.status !== 404) process.exit(1);`,
    ),
    env: localEnv(17_370, { ERRORS_INGEST_PORT: "17371", ...TEST_MODE }),
  },
  artifacts: {
    command: healthProbeSmoke("artifacts", 17_440),
    // Both image smokes boot without backing services. The probe uses the
    // internal host class, which differs from the app and content origins.
    env: localEnv(17_440, {
      DATABASE_URL: "postgresql://smoke:smoke@127.0.0.1:15432/artifacts",
      S3_ENDPOINT: "http://127.0.0.1:19000",
      AWS_ACCESS_KEY_ID: "smoke",
      AWS_SECRET_ACCESS_KEY: "smoke",
      ARTIFACTS_APP_ORIGIN: "http://artifacts.smoke.test",
      ARTIFACTS_CONTENT_ORIGIN: "http://artifacts-content.smoke.test",
      ARTIFACTS_OPERATOR_LOGINS: "smoke@example.test",
      ...TEST_MODE,
    }),
  },
  experiments: {
    command: "cd /app/packages/experiments && bun run smoke",
    env: {},
  },
  analytics: {
    command: backgroundProbeSmoke(
      "analytics",
      "src/index.ts",
      `const h1 = await fetch("http://127.0.0.1:17460/healthz"); const h2 = await fetch("http://127.0.0.1:17461/healthz"); const tjs = await fetch("http://127.0.0.1:17461/t.js"); const body = await tjs.text(); if (!h1.ok || !h2.ok || !tjs.ok || tjs.headers.get("cross-origin-resource-policy") !== "cross-origin" || !body.includes("sjAnalytics")) process.exit(1);`,
    ),
    env: localEnv(17_460, {
      ANALYTICS_INGEST_PORT: "17461",
      DATABASE_URL: `${SMOKE_POSTGRES}analytics`,
    }),
  },
  "test-engine": {
    command: healthProbeSmoke("test-engine", 17_466),
    env: localEnv(17_466, {
      DATABASE_URL: `${SMOKE_POSTGRES}test-engine`,
      TEST_ENGINE_INGEST_TOKEN: "smoke-test-engine-ingest-token",
    }),
  },
  agents: {
    command: healthProbeSmoke("agents", 17_465),
    env: localEnv(17_465, { AGENTS_DATABASE_URL: `${SMOKE_POSTGRES}agents` }),
  },
  "storm-account": {
    command: backgroundProbeSmoke(
      "storm-account",
      "dist/server/index.js",
      `const health = await Promise.all([17424, 17425].map(port => fetch("http://127.0.0.1:" + port + "/healthz"))); if (health.some(response => !response.ok)) process.exit(1);`,
    ),
    env: localEnv(17_424, {
      STORM_ACCOUNT_INTERNAL_PORT: "17425",
      STORM_ACCOUNT_PUBLIC_ORIGIN: "http://127.0.0.1:17424",
      STORM_ACCOUNT_DATABASE_PATH: "/tmp/storm-account-smoke.sqlite",
      STORM_ACCOUNT_LOGIN_HMAC_KEY: "A".repeat(43),
      STORM_ACCOUNT_INTERNAL_TOKEN: "test-only-account-smoke-bearer-token",
    }),
  },
  "llm-gateway": {
    command: "/usr/local/bin/llm-gateway --smoke",
    env: {},
  },
  browser: {
    command: "cd /app/packages/browser && bun src/smoke.ts",
    env: {},
  },
  orange: {
    command: "cd /app/packages/orange && bun src/smoke.ts",
    env: {},
  },
};

/** The command and environment the in-image runner executes for `target`. */
export function imageSmokeCommand(target: string): SmokeCommand {
  const command = commands[target];
  if (command === undefined) {
    throw new Error(`no in-image smoke command exists for ${target}`);
  }
  return command;
}

if (import.meta.main) {
  const target = Bun.env["CI_IMAGE_SMOKE_TARGET"];
  if (target === undefined || target.length === 0) {
    throw new Error("CI_IMAGE_SMOKE_TARGET is required");
  }
  const expectedContractHash = Bun.env["EXPECTED_CONTRACT_HASH"];
  const actualContractHash = Bun.env["CONTRACT_HASH"];
  if (
    target === "scout-for-lol" &&
    expectedContractHash !== undefined &&
    actualContractHash !== expectedContractHash
  ) {
    throw new Error(
      `Scout contract hash mismatch: expected ${expectedContractHash}, found ${String(actualContractHash)}`,
    );
  }
  const { command, env } = imageSmokeCommand(target);
  const fixture =
    target === "errors" ? await import("./smoke/errors-postgres.ts") : null;
  const result =
    fixture === null
      ? await runShell(command, env)
      : await fixture.withErrorsSmokePostgres((databaseUrl) =>
          runShell(command, { ...env, DATABASE_URL: databaseUrl }),
        );
  if (result.exitCode !== 0) {
    throw new Error(
      `${target} in-image smoke failed with exit ${String(result.exitCode)}:\n${result.output}`,
    );
  }
  console.log(`${target} in-image smoke passed`);
}
