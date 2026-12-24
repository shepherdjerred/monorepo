import { llmChildEnvironment } from "#activities/agent/llm-child-environment.ts";
import { botCloneCacheDir } from "#activities/bot-clone.ts";
import { runCommand } from "./data-dragon-shell.ts";

/**
 * Run Scout's Data Dragon updater, which also classifies new splash art with a
 * model and so gets the Data Dragon gateway key.
 */
export async function runDataDragonUpdater(
  repoDir: string,
  version: string,
): Promise<void> {
  await runCommand(["bun", "run", "update-data-dragon", version], {
    cwd: `${repoDir}/packages/scout-for-lol/packages/data`,
    env: {
      ...llmChildEnvironment("temporal-scout-data-dragon"),
      // The updater's snapshot-regeneration step runs `bun run test`, which
      // loads scout's `configuration.ts` whose `env-var` validator only
      // accepts ENVIRONMENT in {dev, beta, prod}. The Temporal worker pod
      // runs with ENVIRONMENT=production and the subprocess inherits it,
      // failing validation. Clear it at the subprocess boundary so Scout
      // falls back to its own default instead of inheriting pod config.
      ENVIRONMENT: undefined,
      // Pins any bun subprocess this updater spawns to the per-clone cache
      // rather than the pod-wide shared one. Its original target (a second
      // root `bun install --force` inside update-data-dragon.ts) is gone, but
      // the isolation should not depend on the updater never installing again.
      BUN_INSTALL_CACHE_DIR: botCloneCacheDir(repoDir),
    },
  });
}
