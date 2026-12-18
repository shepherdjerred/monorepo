import type { CiImages } from "#src/images.ts";
import { diagnosticBodyCommand } from "#src/pipeline/diagnostics.ts";
import { GLOBAL_SELECTOR_INPUTS } from "#src/pipeline/inputs.ts";
import { GITHUB_DOWNLOAD, HANDOFF_KEYS } from "#src/pipeline/lanes/tofu.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import {
  TEST_ENGINE_INGEST_ENVIRONMENT,
  TEST_ENGINE_INGEST_TOKEN,
} from "#src/pipeline/test-engine-ingest.ts";
import { MEDIUM_TIER } from "#src/pipeline/tiers.ts";

/**
 * Alert dashboard against a real SQLite file.
 *
 * The package's ordinary tests run in the `verify` graph; this lane exists to
 * exercise the Prisma migration path against an actual database file rather
 * than a mock, which is the only way a bad migration surfaces before deploy.
 *
 * Keeps `commands[0]` as toolchain bootstrap and `commands[1]` as `bun-install.sh`
 * so `groupSmallChecks` can share one install step when small-check grouping is
 * enabled.
 *
 * Skips cleanly once `packages/alert-dashboard/prisma/schema.prisma` declares
 * `provider = "postgresql"`, when Hub's database integration coverage moves to
 * `verify-extended`.
 */
export function alertDashboardSteps(images: CiImages): CiStep[] {
  const junitReport =
    ".ci-reports/junit/shepherdjerred__alert-dashboard/vitest-sqlite.xml";
  return [
    {
      key: "alert-dashboard-sqlite",
      label: "alert dashboard (sqlite)",
      image: images.base,
      environment: {
        ...TEST_ENGINE_INGEST_ENVIRONMENT,
      },
      commands: [
        // Runtime scope: this lane needs the language runtimes, not the full
        // developer toolchain.
        "MISE_TOOLCHAIN_SCOPE=runtime . ci/scripts/toolchain.sh",
        "ci/scripts/bun-install.sh --frozen-lockfile --filter '@shepherdjerred/alert-dashboard' --filter '@shepherdjerred/root-scripts'",
        diagnosticBodyCommand("alert-dashboard-sqlite", [
          "rm -rf .ci-reports/junit",
          `if grep -Eq '^[[:space:]]*provider[[:space:]]*=[[:space:]]*"postgresql"[[:space:]]*$' packages/alert-dashboard/prisma/schema.prisma; then`,
          '  echo "alert-dashboard schema uses PostgreSQL; skipping legacy SQLite lane (covered by verify-extended)"',
          "  exit 0",
          "fi",
          "mkdir -p .ci-reports/junit/shepherdjerred__alert-dashboard",
          "export DATABASE_URL='file:/tmp/alert-dashboard.db'",
          "bun --no-install run --cwd packages/alert-dashboard generate",
          "bun --no-install run --cwd packages/alert-dashboard migrate:deploy",
          `exit_code=0; (cd packages/alert-dashboard && bun --no-install --bun vitest --config ../../vitest.config.ts run ./integration/sqlite.integration.test.ts --reporter=default --reporter=junit --outputFile="../../${junitReport}") || exit_code=$?`,
          `if [ -s "${junitReport}" ]; then bun --no-install scripts/ci/namespace-playwright-reports.ts --file "${junitReport}" "@shepherdjerred/alert-dashboard"; fi`,
          'exit "$exit_code"',
        ]),
      ],
      timeoutMinutes: 30,
      resources: MEDIUM_TIER,
      secrets: [GITHUB_DOWNLOAD, TEST_ENGINE_INGEST_TOKEN, ...HANDOFF_KEYS],
      changed: {
        include: [
          ...GLOBAL_SELECTOR_INPUTS,
          "bun.lock",
          "bunfig.toml",
          "package.json",
          "packages/alert-dashboard/**",
          "packages/oxlint-config/**",
        ],
      },
    },
  ];
}
