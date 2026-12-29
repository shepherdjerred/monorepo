import os from "node:os";
import path from "node:path";
import {
  createDefaultSyncAppsDeps,
  ensureSyncApps,
} from "#src/node/sync-apps.ts";

const USAGE_TEXT = "Usage: iris-sync-apps";

async function main(): Promise<void> {
  const rawArgs = new Set(Bun.argv.slice(2));
  if (rawArgs.has("-h") || rawArgs.has("--help")) {
    process.stdout.write(`${USAGE_TEXT}\n`);
    process.exit(0);
  }
  const irisHome = Bun.env["IRIS_HOME"] ?? path.join(os.homedir(), ".iris");
  const runDir = path.join(irisHome, "run");
  const status = await ensureSyncApps(createDefaultSyncAppsDeps(runDir));
  if (status.error !== null) {
    process.stderr.write(`iris-sync-apps failed: ${status.error}\n`);
    process.exit(1);
  }
  if (status.actions.length > 0) {
    process.stdout.write(
      `[${status.checkedAt}] iris-sync-apps actions=${status.actions.join(",")}\n`,
    );
  }
}

await main();
