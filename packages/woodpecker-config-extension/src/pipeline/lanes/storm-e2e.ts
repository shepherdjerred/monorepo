import type { CiImages } from "#src/images.ts";
import { nightlyConcurrency } from "#src/pipeline/lanes/nightly-concurrency.ts";
import { diagnosticCommands } from "#src/pipeline/diagnostics.ts";
import { GITHUB_DOWNLOAD, HANDOFF_KEYS } from "#src/pipeline/lanes/tofu.ts";
import type { CiStep, ResourceTier } from "#src/pipeline/model.ts";
import {
  TEST_ENGINE_INGEST_ENVIRONMENT,
  TEST_ENGINE_INGEST_TOKEN,
} from "#src/pipeline/test-engine-ingest.ts";
import { MEDIUM_TIER, SERVICE_TIER } from "#src/pipeline/tiers.ts";

const PAPER_SERVER_IMAGE =
  "itzg/minecraft-server:2026.11.1-java25@sha256:0634ff76eee896c7e9760a35117d24fad394857d10bc8c1d9bc7f7ff7deef3c2";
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
 * The suites drive Paper with scripted clients, which outgrows the medium
 * tier. The smoke, measured 2026-11-26 (286 pods): memory p90 4.2 GiB, max 4.4
 * GiB; lifetime-average CPU p50 1.95 cores.
 */
const STORM_SUITE_TIER = {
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
const PAPER_E2E_STEP_KEY = "paper-e2e-nightly";
const PAPER_FULL_STEP_KEY = "paper-full-nightly";

/** One `packages/the-storm` test script against its own Paper server. */
type PaperSuite = {
  readonly key:
    | typeof PAPER_SMOKE_STEP_KEY
    | typeof PAPER_E2E_STEP_KEY
    | typeof PAPER_FULL_STEP_KEY;
  readonly label: string;
  readonly script: "test:smoke" | "test:e2e" | "test:full";
  readonly timeoutMinutes: number;
  /** Report results without failing the nightly. */
  readonly reportOnly: boolean;
  /**
   * Added to the test step. A trial suite's deadline comes before the step's
   * limit, so a run that is too slow still uploads what it has.
   */
  readonly environment: Readonly<Record<string, string>>;
  /** Added to, or replacing, the Paper server's settings. */
  readonly serverEnvironment: Readonly<Record<string, string>>;
  readonly serverTier: ResourceTier;
};

/**
 * Settings the gameplay suites get from a local run (`basePaperEnv` in
 * `packages/mc-harness`): the chat command length the safety suite sends, and
 * a world without features.
 */
const GAMEPLAY_SERVER_ENVIRONMENT = {
  JVM_DD_OPTS: "paper.maxChatCommandInputSize=4096",
  GENERATOR_SETTINGS: JSON.stringify({
    layers: [
      { block: "minecraft:bedrock", height: 1 },
      { block: "minecraft:dirt", height: 2 },
      { block: "minecraft:grass_block", height: 1 },
    ],
    biome: "minecraft:plains",
    features: false,
    lakes: false,
    structure_overrides: [],
  }),
} as const;

/**
 * The full profile's 8G heap under the 10Gi limit a local run uses
 * (`fullResources` in `packages/the-storm/tests/e2e/gameplay-fixtures.ts`).
 * Unmeasured in CI: the request covers the heap until the trial has numbers.
 */
const PAPER_FULL_SERVICE_TIER = {
  ...PAPER_SERVICE_TIER,
  cpuRequest: "1",
  memoryRequest: "8Gi",
  memoryLimit: "10Gi",
} as const;

const SUITES: readonly PaperSuite[] = [
  {
    key: PAPER_SMOKE_STEP_KEY,
    label: "Paper 26.3 + The Storm smoke",
    script: "test:smoke",
    timeoutMinutes: 10,
    reportOnly: false,
    environment: { STORM_E2E_FULL: "0" },
    serverEnvironment: {},
    serverTier: PAPER_SERVICE_TIER,
  },
  {
    key: PAPER_E2E_STEP_KEY,
    label: "Paper 26.3 + The Storm gameplay (trial)",
    script: "test:e2e",
    timeoutMinutes: 75,
    reportOnly: true,
    environment: { STORM_E2E_FULL: "0", STORM_E2E_DEADLINE_MINUTES: "60" },
    serverEnvironment: GAMEPLAY_SERVER_ENVIRONMENT,
    serverTier: PAPER_SERVICE_TIER,
  },
  {
    key: PAPER_FULL_STEP_KEY,
    label: "Paper 26.3 + every Storm module (trial)",
    script: "test:full",
    timeoutMinutes: 135,
    reportOnly: true,
    environment: {
      STORM_E2E_FULL: "1",
      STORM_E2E_DEADLINE_MINUTES: "120",
      STORM_E2E_QUERY_PORT: "25565",
    },
    serverEnvironment: {
      ...GAMEPLAY_SERVER_ENVIRONMENT,
      MEMORY: "8G",
      ENABLE_QUERY: "true",
      // Malformed on purpose: JDA rejects it locally, so nothing reaches
      // Discord.
      DISCORD_BOT_TOKEN: "invalid-storm-fixture-token",
      DISCORD_CHANNEL_ID: "1",
    },
    serverTier: PAPER_FULL_SERVICE_TIER,
  },
];

/**
 * The Storm's suites on a real Paper server. None is part of the pull-request
 * graph: the nightly extended pipeline (`extended.ts`) runs each as its own
 * workflow on the newest verified main commit.
 *
 * The smoke must pass. The gameplay and all-module suites are a trial that
 * measures their cost and failure rate, so their failures are reported to Test
 * Engine and do not fail the night.
 */
export function stormE2eSteps(images: CiImages): CiStep[] {
  return SUITES.map((suite) => paperStep(images, suite));
}

function paperStep(images: CiImages, suite: PaperSuite): CiStep {
  const workspace = PAPER_WORKSPACE;
  const pluginDir = `${workspace}/plugins`;
  const dataDir = `${workspace}/data`;
  const junitReport = `.ci-reports/junit/shepherdjerred__the-storm/vitest-${suite.key.replace("-nightly", "")}.xml`;
  return {
    key: suite.key,
    label: suite.label,
    image: images.base,
    commands: diagnosticCommands(suite.key, [
      "MISE_TOOLCHAIN_SCOPE=minecraft . ci/scripts/toolchain.sh",
      "rm -rf .ci-reports/junit",
      "mkdir -p .ci-reports/junit/shepherdjerred__the-storm",
      'ci/scripts/bun-install.sh --frozen-lockfile --filter "@shepherdjerred/the-storm" --filter "@shepherdjerred/root-scripts"',
      "bun --no-install run --cwd packages/the-storm build:plugin",
      "bun --no-install packages/the-storm/tests/e2e/prepare-sidecar.ts",
      `bash packages/the-storm/server/boot-check.sh --verify-enabled-modules "${pluginDir}/TheStorm/config.yml" "${dataDir}/logs/latest.log"`,
      `export CI_JUNIT_REPORT_PATH="$PWD/${junitReport}"`,
      `exit_code=0; bun --no-install run --cwd packages/the-storm ${suite.script} || exit_code=$?`,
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
      STORM_E2E_BRAIN_HOST: BRAIN_HOST,
      STORM_E2E_BRAIN_PORT: BRAIN_PORT,
      STORM_E2E_BRAIN_TOKEN: BRAIN_TOKEN,
      ...suite.environment,
    },
    timeoutMinutes: suite.timeoutMinutes,
    ...(suite.reportOnly ? { allowFailure: true } : {}),
    // Serialize the two trials' services while keeping the required smoke independent.
    concurrency: nightlyConcurrency(suite.key),
    resources: STORM_SUITE_TIER,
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
          ...suite.serverEnvironment,
        },
        resources: suite.serverTier,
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
