import path from "node:path";
import { defineConfig, mergeConfig } from "vitest/config";
import { z } from "zod";
import { runDeadline } from "./tests/e2e/harness/external/run-deadline.ts";

// The repository-wide Vitest config is untyped TypeScript; loading it by a
// computed path keeps it out of this package's strict type program.
const rootConfigPath = path.join(
  import.meta.dirname,
  "..",
  "..",
  "vitest.config.ts",
);
const RootConfigModuleSchema = z.object({
  default: z.record(z.string(), z.unknown()),
});
const rootConfig = RootConfigModuleSchema.parse(
  await import(rootConfigPath),
).default;

// Real-server end-to-end suite: one disposable Paper server per run, shared
// by every file. Run with `bun run test:e2e` after building TheStorm.jar.
export function paperTestConfig(include: string[]) {
  const junitPath =
    typeof Bun === "undefined"
      ? undefined
      : Bun.env["CI_JUNIT_REPORT_PATH"]?.trim();
  // The nightly trial sets a deadline so a slow run still reports its results.
  const deadline =
    typeof Bun === "undefined"
      ? undefined
      : Bun.env["STORM_E2E_DEADLINE_MINUTES"];
  return mergeConfig(
    rootConfig,
    defineConfig({
      test: {
        include,
        ...(junitPath !== undefined && junitPath.length > 0
          ? {
              reporters: [
                "default",
                ["junit", { outputFile: junitPath }],
                ...(deadline === undefined
                  ? []
                  : [
                      runDeadline(z.coerce.number().positive().parse(deadline)),
                    ]),
              ],
            }
          : {}),
        globalSetup: [
          path.join(import.meta.dirname, "tests/e2e/global-setup.ts"),
        ],
        // One shared server and world: files must not race each other.
        fileParallelism: false,
        testTimeout: 60_000,
        // Covers a cold boot that downloads Paper and patches the Mojang jar.
        hookTimeout: 200_000,
      },
    }),
  );
}

export default paperTestConfig(["tests/e2e/**/*.e2e.test.ts"]);
