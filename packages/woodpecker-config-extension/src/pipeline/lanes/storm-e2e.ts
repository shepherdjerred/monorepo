import type { CiImages } from "#src/images.ts";
import { diagnosticCommands } from "#src/pipeline/diagnostics.ts";
import { GITHUB_DOWNLOAD, HANDOFF_KEYS } from "#src/pipeline/lanes/tofu.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import {
  TEST_ENGINE_INGEST_ENVIRONMENT,
  TEST_ENGINE_INGEST_TOKEN,
} from "#src/pipeline/test-engine-ingest.ts";
import { MEDIUM_TIER, SERVICE_TIER } from "#src/pipeline/tiers.ts";

const PAPER_SERVER_IMAGE =
  "itzg/minecraft-server:2026.12.0-java25@sha256:a24eddcd8030a3d1debf24ab0a569203838481abf77bcf8225c9ee4254b066b1";
const REPO_ROOT = "/woodpecker/src/github.com/shepherdjerred/monorepo";
const PAPER_WORKSPACE =
  "/woodpecker/src/github.com/shepherdjerred/monorepo/packages/the-storm/.cache/e2e/woodpecker";
const SHARED_PLUGINS =
  "/woodpecker/src/github.com/shepherdjerred/monorepo/packages/the-storm/.cache/e2e/sidecar-plugins";
const RCON_PASSWORD = "storm-e2e-ci-rcon-password";
// Test-only pseudonymisation salt: the rwf module refuses to enable with
// recording on and no salt, and the owned rwf.yml ships with recording on.
const RWF_RECORDING_SALT = "storm-e2e-ci-recording-salt";
const BRAIN_HOST = "storm-brain";
const BRAIN_PORT = "18081";
const BRAIN_TOKEN = "storm-e2e-ci-brain-token";

/**
 * Paper with a 1G heap. Measured 2026-11-26 (286 pods): memory max 1.8 GiB;
 * CPU p90 peak 1.1 cores, lifetime average 0.25. A service holds its request
 * while the step waits for admission, so it reserves only what it uses.
 */
const PAPER_SERVICE_TIER = {
  cpuRequest: "500m",
  cpuLimit: "4",
  memoryRequest: "2Gi",
  memoryLimit: "8Gi",
  ephemeralStorageRequest: "2Gi",
  ephemeralStorageLimit: "12Gi",
} as const;

/**
 * The smoke test drives Paper with scripted clients, which outgrows the
 * medium tier. Measured 2026-11-26 (286 pods): memory p90 4.2 GiB, max 4.4
 * GiB; lifetime-average CPU p50 1.95 cores.
 */
const STORM_SMOKE_TIER = {
  ...MEDIUM_TIER,
  cpuRequest: "2",
  memoryRequest: "5Gi",
} as const;

/**
 * The deployed extension image is what actually starts Paper. Read the pin
 * from the checkout so a later plugins.json bump does not wait on another
 * image rollout. A missing or malformed pin fails the service.
 */
function paperStartCommand(dataDir: string, pluginDir: string): string {
  const manifest = `${REPO_ROOT}/packages/the-storm/server/plugins.json`;
  return [
    `mkdir -p ${dataDir}/logs`,
    "rm -rf /data/logs",
    `ln -s ${dataDir}/logs /data/logs`,
    `until test -f ${pluginDir}/.ready; do sleep 1; done`,
    `manifest=${manifest}`,
    // Trims around the pin instead of capturing it, so the command carries no
    // backslash for Woodpecker's substitution to rewrite.
    `paper_version=$(sed -nE '/"paper"/,/paperDefaults/ { /"version": "[0-9][0-9.]*-[0-9]+"/ { s/.*"version": "//; s/".*//; p; }; }' "$manifest")`,
    "VERSION=${paper_version%-*}",
    "PAPER_BUILD=${paper_version#*-}",
    'if [ -z "$VERSION" ] || [ -z "$PAPER_BUILD" ] || [ "$VERSION-$PAPER_BUILD" != "$paper_version" ]; then echo "Could not read the Paper pin from plugins.json" >&2; exit 1; fi',
    "export VERSION PAPER_BUILD",
    "exec /start",
  ].join("; ");
}

export const PAPER_SMOKE_STEP_KEY = "paper-smoke-nightly";

/**
 * Light Paper smoke check. It is not part of the pull-request graph: the
 * nightly extended pipeline (`extended.ts`) runs it as a second workflow on
 * the newest verified main commit, and committers run `test:smoke` locally.
 * Extended Minecraft acceptance is committer-run.
 */
export function stormE2eSteps(images: CiImages): CiStep[] {
  return [stormSmokeStep(images)];
}

function stormSmokeStep(images: CiImages): CiStep {
  const workspace = PAPER_WORKSPACE;
  const pluginDir = `${workspace}/plugins`;
  const dataDir = `${workspace}/data`;
  const junitReport =
    ".ci-reports/junit/shepherdjerred__the-storm/vitest-paper-smoke.xml";
  return {
    key: PAPER_SMOKE_STEP_KEY,
    label: "Paper 26.3 + The Storm smoke",
    image: images.base,
    commands: diagnosticCommands(PAPER_SMOKE_STEP_KEY, [
      "MISE_TOOLCHAIN_SCOPE=minecraft . ci/scripts/toolchain.sh",
      "rm -rf .ci-reports/junit",
      "mkdir -p .ci-reports/junit/shepherdjerred__the-storm",
      'ci/scripts/bun-install.sh --frozen-lockfile --filter "@shepherdjerred/the-storm" --filter "@shepherdjerred/root-scripts"',
      "bun --no-install run --cwd packages/the-storm build:plugin",
      "bun --no-install packages/the-storm/tests/e2e/prepare-sidecar.ts",
      `export CI_JUNIT_REPORT_PATH="$PWD/${junitReport}"`,
      "exit_code=0; bun --no-install run --cwd packages/the-storm test:smoke || exit_code=$?",
      `if [ -s "${junitReport}" ]; then bun --no-install scripts/ci/namespace-playwright-reports.ts --file "${junitReport}" "@shepherdjerred/the-storm"; fi`,
      'exit "$exit_code"',
    ]),
    environment: {
      ...TEST_ENGINE_INGEST_ENVIRONMENT,
      STORM_E2E_HOST: "paper",
      STORM_E2E_GAME_PORT: "25565",
      STORM_E2E_RCON_HOST: "paper",
      STORM_E2E_RCON_PORT: "25575",
      STORM_E2E_RCON_PASSWORD: RCON_PASSWORD,
      STORM_E2E_LOG_FILE: `${dataDir}/logs/latest.log`,
      STORM_E2E_PLUGIN_DIR: pluginDir,
      STORM_E2E_DATA_DIR: dataDir,
      // Paper and the suite share the selected plugin root.
      STORM_E2E_STORM_DATA_DIR: `${SHARED_PLUGINS}/TheStorm`,
      STORM_E2E_FULL: "0",
      STORM_E2E_BRAIN_HOST: BRAIN_HOST,
      STORM_E2E_BRAIN_PORT: BRAIN_PORT,
      STORM_E2E_BRAIN_TOKEN: BRAIN_TOKEN,
    },
    timeoutMinutes: 10,
    // The Paper and brain services hold admission quota before their test
    // step starts. One nightly request runs at a time.
    concurrency: { limit: 1, group: PAPER_SMOKE_STEP_KEY },
    resources: STORM_SMOKE_TIER,
    secrets: [GITHUB_DOWNLOAD, TEST_ENGINE_INGEST_TOKEN, ...HANDOFF_KEYS],
    services: [
      {
        name: "paper",
        image: PAPER_SERVER_IMAGE,
        commands: [paperStartCommand(dataDir, pluginDir)],
        environment: {
          EULA: "TRUE",
          TYPE: "PAPER",
          VERSION: "26.3",
          PAPER_BUILD: "273",
          ONLINE_MODE: "FALSE",
          ENABLE_RCON: "true",
          RCON_PASSWORD,
          SKIP_DOWNLOAD_DEFAULTS: "true",
          MEMORY: "1G",
          LEVEL_TYPE: "minecraft:flat",
          GENERATE_STRUCTURES: "false",
          SPAWN_PROTECTION: "0",
          DIFFICULTY: "peaceful",
          MODE: "survival",
          VIEW_DISTANCE: "4",
          SIMULATION_DISTANCE: "4",
          ENABLE_AUTOPAUSE: "false",
          STORM_BRAIN_BEARER_TOKEN: BRAIN_TOKEN,
          // The rwf join gate stays closed with FLAGS_URL unset, so point at
          // the fake brain's Flags endpoint.
          FLAGS_URL: `http://${BRAIN_HOST}:${BRAIN_PORT}`,
          FLAGS_DEPLOYMENT: "minecraft/tsmc",
          ANALYTICS_INGEST_URL: `http://${BRAIN_HOST}:${BRAIN_PORT}`,
          ANALYTICS_WRITE_TOKEN: "sjw_test",
          RWF_RECORDING_SALT,
          EXTRA_ARGS: `--plugins ${SHARED_PLUGINS}`,
          COPY_CONFIG_SRC: `${dataDir}/config`,
          COPY_CONFIG_DEST: "/data",
        },
        resources: PAPER_SERVICE_TIER,
      },
      {
        name: BRAIN_HOST,
        image: images.base,
        commands: [
          `until test -f ${workspace}/brain.start; do sleep 1; done; cd /woodpecker/src/github.com/shepherdjerred/monorepo; exec bun --no-install packages/the-storm/tests/e2e/harness/fake-brain.ts`,
        ],
        environment: {
          STORM_E2E_BRAIN_PORT: BRAIN_PORT,
          STORM_E2E_BRAIN_TOKEN: BRAIN_TOKEN,
        },
        resources: SERVICE_TIER,
      },
    ],
  };
}
