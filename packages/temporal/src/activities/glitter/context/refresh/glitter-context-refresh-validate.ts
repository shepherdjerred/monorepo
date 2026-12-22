import type { BotCloneCommandRunner } from "#activities/bot-clone.ts";
import { runCommand } from "#activities/data-dragon/data-dragon-shell.ts";

const PACKAGE_PATH = "packages/glitter-context";
const PACKAGE_NAME = "@shepherdjerred/glitter-context";

/**
 * Regenerates and validates `@shepherdjerred/glitter-context` inside an
 * ephemeral bot clone. Runs package checks through Turborepo from the repo root
 * so workspace dependencies (such as `@shepherdjerred/oxlint-config`) build
 * before `typecheck` and `lint`, with `--concurrency=1` so the package's
 * per-task `scripts/generate.ts` calls do not race on `src/generated-data.ts`.
 */
export async function validateRefreshClone(
  repoDir: string,
  commandRunner: BotCloneCommandRunner = runCommand,
): Promise<void> {
  const packageDir = `${repoDir}/${PACKAGE_PATH}`;
  await commandRunner(["bun", "run", "scripts/generate.ts"], {
    cwd: packageDir,
  });
  await commandRunner(
    [
      "bunx",
      "--no-install",
      "oxfmt",
      "--write",
      "data",
      "src/generated-data.ts",
    ],
    { cwd: packageDir },
  );
  await commandRunner(
    [
      "bunx",
      "--no-install",
      "turbo",
      "run",
      "typecheck",
      "test",
      "lint",
      "build",
      "--concurrency=1",
      `--filter=${PACKAGE_NAME}`,
    ],
    { cwd: repoDir },
  );
}
