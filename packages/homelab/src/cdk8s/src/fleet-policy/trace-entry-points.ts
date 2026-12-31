/**
 * The repository file each traced container starts, by its Delivery image, or
 * by `<image> <script>` when the container names a script instead of running
 * the image's default command.
 *
 * Two checks keep it true. The fleet policy test requires an entry for every
 * container that is given the trace collector, and rejects one no container
 * uses. `bun run check-platform-conventions` requires each file to reach code
 * that starts tracing, and to be what the image's Dockerfile runs.
 */
export const TRACE_ENTRY_POINTS: ReadonlyMap<string, string> = new Map([
  ["agents", "packages/agents/src/index.ts"],
  ["alert-dashboard", "packages/alert-dashboard/src/server/index.ts"],
  ["analytics", "packages/analytics/src/index.ts"],
  ["antispam", "packages/antispam/src/index.ts"],
  // Runs both `discord-plays-*` backends in its own process.
  ["arcade", "packages/arcade/packages/backend/src/index.ts"],
  ["charts", "packages/charts/src/main.rs"],
  ["ci-cache", "packages/ci-cache/src/main.rs"],
  ["delivery", "packages/delivery/src/server/index.ts"],
  ["delivery-control-plane", "packages/temporal/src/worker.ts"],
  ["errors", "packages/errors/src/index.ts"],
  ["experiments", "packages/experiments/src/index.ts"],
  ["finance", "packages/finance/src/index.ts"],
  ["flags", "packages/flags/src/index.ts"],
  ["golink", "packages/golink/src/server/index.ts"],
  ["llm-gateway", "packages/llm-gateway/src/main.rs"],
  ["mail", "packages/mail/src/index.ts"],
  ["mailbox", "packages/mailbox/src/index.ts"],
  ["orange", "packages/orange/src/index.ts"],
  ["scout-for-lol", "packages/scout-for-lol/packages/backend/src/index.ts"],
  ["starlight-karma-bot", "packages/starlight-karma-bot/scripts/start.ts"],
  ["storm-account", "packages/storm-account/src/server/index.ts"],
  ["storm-brain", "packages/storm-brain/src/index.ts"],
  ["storm-stats", "packages/storm-stats/src/index.ts"],
  ["streambot", "packages/streambot/src/index.ts"],
  ["support", "packages/support/src/index.ts"],
  ["tasknotes-server", "packages/tasknotes-server/src/index.ts"],
  ["temporal-worker", "packages/temporal/src/worker.ts"],
  ["test-engine", "packages/test-engine/src/index.ts"],
  ["tracker", "packages/tracker/src/server/index.ts"],
  [
    "woodpecker-config-extension",
    "packages/woodpecker-config-extension/src/index.ts",
  ],
]);
