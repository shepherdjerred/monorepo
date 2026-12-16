import type { CiImages } from "#src/images.ts";
import { diagnosticCommands } from "#src/pipeline/diagnostics.ts";
import { GLOBAL_SELECTOR_INPUTS } from "#src/pipeline/inputs.ts";
import { GITHUB_DOWNLOAD, HANDOFF_KEYS } from "#src/pipeline/lanes/tofu.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import {
  TEST_ENGINE_INGEST_ENVIRONMENT,
  TEST_ENGINE_INGEST_TOKEN,
} from "#src/pipeline/test-engine-ingest.ts";
import { MEDIUM_TIER, SERVICE_TIER } from "#src/pipeline/tiers.ts";

/**
 * llm-observability end-to-end suite, against real Tempo and MinIO.
 *
 * Woodpecker services are separate pods that mount the step's workspace, so
 * the config is simply a file in the repository next to the suite that uses
 * it, and the suite reaches each service by its name as a hostname. The ConfigMap, the
 * yq init container, and the version-lag problem all go away together.
 *
 * The suite creates its bucket through its existing signed S3 helper after
 * MinIO becomes ready, avoiding a third pod or a client binary in ci-base.
 */

const TEMPO_CONFIG = "packages/llm-observability/test/tempo.yaml";
const MINIO_ROOT = "minioadmin";

export function observabilityE2eSteps(images: CiImages): CiStep[] {
  const junitReport =
    ".ci-reports/junit/shepherdjerred__llm-observability/vitest-docker-e2e.xml";
  return [
    {
      key: "docker-e2e",
      label: "llm-observability e2e",
      image: images.base,
      environment: {
        ...TEST_ENGINE_INGEST_ENVIRONMENT,
      },
      commands: diagnosticCommands("docker-e2e", [
        ". ci/scripts/toolchain.sh",
        "rm -rf .ci-reports/junit",
        'ci/scripts/bun-install.sh --frozen-lockfile --filter "@shepherdjerred/llm-observability" --filter "@shepherdjerred/root-scripts"',
        `export CI_JUNIT_REPORT_PATH="$PWD/${junitReport}"`,
        "exit_code=0; bun --no-install run --cwd packages/llm-observability test:e2e:ci || exit_code=$?",
        `if [ -s "${junitReport}" ]; then bun --no-install scripts/ci/namespace-playwright-reports.ts --file "${junitReport}" "@shepherdjerred/llm-observability"; fi`,
        'exit "$exit_code"',
      ]),
      timeoutMinutes: 30,
      // Tempo and MinIO hold admission quota while the step waits for its
      // own, so bound them across every agent, PR and main push. Measured
      // 2026-11-27 over 72 h (232 runs, run time p50 53 s, p90 173 s): at
      // most three held their services at once, and replaying those
      // arrivals at a cap of three delays 0.4% of runs past a minute.
      concurrency: { limit: 3, group: "docker-e2e" },
      resources: MEDIUM_TIER,
      secrets: [GITHUB_DOWNLOAD, TEST_ENGINE_INGEST_TOKEN, ...HANDOFF_KEYS],
      services: [
        {
          name: "tempo",
          image: images.catalog["grafana/tempo"],
          // Tempo's image is distroless and has no /bin/sh for Woodpecker's
          // `commands` wrapper. Services share the checkout at this path.
          entrypoint: [
            "/tempo",
            `-config.file=/woodpecker/src/github.com/shepherdjerred/monorepo/${TEMPO_CONFIG}`,
          ],
          resources: SERVICE_TIER,
        },
        {
          name: "minio",
          image: images.catalog["pgsty/silo"],
          commands: ["silo server /data --console-address :9001"],
          environment: {
            MINIO_ROOT_USER: MINIO_ROOT,
            MINIO_ROOT_PASSWORD: MINIO_ROOT,
          },
          resources: SERVICE_TIER,
        },
      ],
      changed: {
        include: [
          ...GLOBAL_SELECTOR_INPUTS,
          "bun.lock",
          "bunfig.toml",
          "package.json",
          "patches/**",
          "turbo.json",
          "packages/llm-observability/**",
          "packages/s3-signed-request/**",
          "packages/oxlint-config/**",
        ],
      },
    },
  ];
}
