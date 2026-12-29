import type { CiImages } from "#src/images.ts";
import { diagnosticCommands } from "#src/pipeline/diagnostics.ts";
import { GITHUB_DOWNLOAD, HANDOFF_KEYS } from "#src/pipeline/lanes/tofu.ts";
import type { CiStep, ResourceTier } from "#src/pipeline/model.ts";
import { BUN_CACHE, BUN_CACHE_CONTROL } from "#src/pipeline/cache.ts";
import { GLOBAL_SELECTOR_INPUTS } from "#src/pipeline/inputs.ts";
import {
  TEST_ENGINE_INGEST_ENVIRONMENT,
  TEST_ENGINE_INGEST_TOKEN,
} from "#src/pipeline/test-engine-ingest.ts";
import { BROWSER_TIER, TURBO_VERIFY_TIER } from "#src/pipeline/tiers.ts";

/**
 * The Scout design audit (`@scout-for-lol/design-audit`): axe, rendered
 * contrast, 24px targets, layout, keyboard focus, same-origin errors and the
 * `toHaveScreenshot` goldens across the public site, the docs site and the
 * seeded app, in the pinned `ci-playwright` image.
 *
 * Two lanes share one command shape:
 *
 * - `scout-design-audit-nightly` is the complete 934-case matrix in 16
 *   sequential shards (`test:e2e:ci`). It is a workflow of the nightly
 *   extended request (`extended.ts`), and a red run fails that request.
 * - `scout-design-audit-<surface>` runs on a pull request that touches a
 *   surface: the golden routes of that surface on the desktop and mobile
 *   Chromium viewports, checked against the committed goldens and never
 *   updating them. A change to the shared design system or to the audit
 *   itself or their session backend selects every surface.
 *
 * The audit boots its own servers (`scripts/run-ci.ts`) and uses neither the
 * browser lane's Turbo cache nor its artifact handoff. A pull request's audit
 * holds only the install token. The nightly also sends its results to Test
 * Engine, so it holds that token and the diagnostics handoff keys.
 */

export const SCOUT_DESIGN_AUDIT_NIGHTLY_KEY = "scout-design-audit-nightly";

const AUDIT_PACKAGE = "packages/scout-for-lol/packages/design-audit";

// With one Playwright worker, the highest lifetime average across 164
// pods was 1.61 CPUs for app and 1.23 for public or docs. The browser
// limits still allow startup bursts while all four request 6.5 CPUs.
function goldenTier(surface: "app" | "public" | "docs"): ResourceTier {
  return {
    ...BROWSER_TIER,
    cpuRequest: surface === "app" ? "1750m" : "1500m",
  };
}
const SCOUT = "packages/scout-for-lol";

/**
 * The browser tier with the audit's memory: it boots Chromium, two Astro dev
 * servers, the Vite app, the Bun backend, PostgreSQL and the Temporal dev
 * server beside one Playwright worker. Measured 2026-12-10 running all 934
 * cases in this image (linux/amd64, emulated on Apple silicon): cgroup memory
 * peak 7.5 GiB per container, so 8Gi is requested. The limit is the reviewed
 * 16 GiB pod limit the audit was sized to under Buildkite.
 */
const NIGHTLY_TIER: ResourceTier = {
  ...BROWSER_TIER,
  memoryRequest: "8Gi",
  memoryLimit: "16Gi",
  ephemeralStorageRequest: "4Gi",
};

/**
 * Install, run the audit, then namespace and index its JUnit reports whether
 * or not it passed, so a red run is still attributable to its workspace.
 */
export function designAuditCommands(
  environment: Readonly<Record<string, string>>,
): string[] {
  const settings = Object.entries(environment).map(
    ([name, value]) => `${name}=${value}`,
  );
  return [
    // The seeded session backend boots a local PostgreSQL cluster.
    "MISE_TOOLCHAIN_SCOPE=postgres . ci/scripts/toolchain.sh",
    // Capture pre-audit install and Vite/design-system prerequisite build output
    // to a temp log and print it only on failure so verbose build logs never
    // crowd Playwright's test output past Woodpecker's 5,641-line log cap.
    'prepare_log="$(mktemp /tmp/scout-design-audit-prepare.XXXXXX)"',
    "prepare_status=0",
    `bun --no-install ${AUDIT_PACKAGE}/scripts/prepare-ci.ts >"$prepare_log" 2>&1 || prepare_status=$?`,
    'if [ "$prepare_status" -ne 0 ]; then cat "$prepare_log"; rm -f "$prepare_log"; exit "$prepare_status"; fi',
    'echo "scout-design-audit: prerequisites ready ($(wc -l < "$prepare_log" | tr -d " ") lines suppressed)"',
    'rm -f "$prepare_log"',
    // Playwright configs use CI=true for the JUnit reporter and one worker;
    // Woodpecker supplies CI=woodpecker by default.
    "export CI=true SCOUT_DESIGN_AUDIT_UPDATE_GOLDENS=",
    "audit_status=0",
    `${[...settings, `bun --no-install run --cwd ${AUDIT_PACKAGE} test:e2e:ci`].join(" ")} || audit_status=$?`,
    "bun --no-install scripts/ci/namespace-playwright-reports.ts",
    "bun --no-install scripts/ci/write-ci-report-index.ts",
    'exit "$audit_status"',
  ];
}

const AUDIT_SECRETS = [GITHUB_DOWNLOAD] as const;
const AUDIT_VOLUMES = [BUN_CACHE, BUN_CACHE_CONTROL] as const;

/**
 * Inputs to every surface, including shared UI and data, audit checks and
 * goldens, CI bootstrap, and the browser image used to render the screenshots.
 */
const SHARED_INPUTS = [
  ...GLOBAL_SELECTOR_INPUTS,
  "bun.lock",
  "bunfig.toml",
  "package.json",
  "turbo.json",
  "ci/ci-playwright/**",
  "ci/scripts/bun-install.sh",
  "ci/scripts/toolchain.sh",
  "scripts/ci/namespace-playwright-reports.ts",
  "scripts/ci/write-ci-report-index.ts",
  `${SCOUT}/packages/backend/**`,
  `${SCOUT}/packages/data/**`,
  `${SCOUT}/packages/design-system/**`,
  `${SCOUT}/packages/domain/**`,
  `${SCOUT}/packages/report/**`,
  `${SCOUT}/packages/temporal/**`,
  `${SCOUT}/scripts/dev/**`,
  `${AUDIT_PACKAGE}/**`,
  `${SCOUT}/package.json`,
  `${SCOUT}/tsconfig.base.json`,
] as const;

const SURFACES = [
  {
    surface: "public",
    label: "Scout design audit (public site)",
    inputs: [
      `${SCOUT}/packages/frontend/**`,
      "packages/astro-opengraph-images/**",
    ],
    shards: 1,
  },
  {
    surface: "docs",
    label: "Scout design audit (docs site)",
    inputs: [
      `${SCOUT}/packages/docs-site/**`,
      "packages/astro-opengraph-images/**",
    ],
    shards: 1,
  },
  {
    surface: "app",
    label: "Scout design audit (app)",
    inputs: [`${SCOUT}/packages/app/**`],
    // The app surface runs ~152 golden cases sequentially on one Playwright
    // worker (10-19m unsharded); splitting into two parallel shards keeps it
    // off the Merge Train critical path.
    shards: 2,
  },
] as const;

function goldenCommands(
  surfaces: string,
  shards: number,
  shard: number,
): string[] {
  return designAuditCommands({
    SCOUT_DESIGN_AUDIT_SURFACES: surfaces,
    SCOUT_DESIGN_AUDIT_GOLDEN_ONLY: "true",
    SCOUT_DESIGN_AUDIT_PROJECTS: "chromium-desktop,chromium-mobile",
    SCOUT_DESIGN_AUDIT_SHARD_COUNT: String(shards),
    ...(shards > 1
      ? { SCOUT_DESIGN_AUDIT_SHARDS: `${String(shard)}-${String(shard)}` }
      : {}),
  });
}

// Two trusted trains can fill the 23 CPU / 62 GiB compute queue with these
// ten jobs. The request for Verify still limits full verifiers to three.
// Each app worker peaked below 2.5 GiB across 98 samples. Keep the larger
// site reservation for the combined public/docs shards.
const APP_REQUEST = { cpuRequest: "1500m", memoryRequest: "3Gi" };
const SITE_REQUEST = { cpuRequest: "1250m", memoryRequest: "4Gi" };
const TRAIN_REQUESTS = new Map<
  string,
  Pick<ResourceTier, "cpuRequest" | "memoryRequest">
>([
  ["verify", { cpuRequest: "6", memoryRequest: "17Gi" }],
  ["scout-design-audit-app-1", APP_REQUEST],
  ["scout-design-audit-app-2", APP_REQUEST],
  ["scout-design-audit-public", SITE_REQUEST],
  ["scout-design-audit-docs", SITE_REQUEST],
]);

/** Size a full verification and all four golden shards as a group. */
function sizeTrainAudits(steps: CiStep[]): CiStep[] {
  const selected = new Map(steps.map((step) => [step.key, step.resources]));
  const verify = selected.get("verify");
  if (
    verify?.cpuRequest !== TURBO_VERIFY_TIER.cpuRequest ||
    verify.memoryRequest !== TURBO_VERIFY_TIER.memoryRequest
  )
    return steps;
  for (const key of TRAIN_REQUESTS.keys()) {
    if (!selected.has(key)) return steps;
  }
  return steps.map((step) => {
    const requests = TRAIN_REQUESTS.get(step.key);
    return requests === undefined
      ? step
      : { ...step, resources: { ...step.resources, ...requests } };
  });
}

/** Repartition only after selection. A single site still runs in full.
 * Keep the original job keys and completion dependencies. Only a full train
 * with both sites and both app shards needs the paired resource requests. */
export function balanceTrainAudits(steps: CiStep[]): CiStep[] {
  const publicSite = steps.find(
    (step) => step.key === "scout-design-audit-public",
  );
  const docs = steps.find((step) => step.key === "scout-design-audit-docs");
  if (publicSite === undefined || docs === undefined) return steps;

  const balanced = steps.map((step) => {
    if (step !== publicSite && step !== docs) return step;
    const shard = step === publicSite ? 1 : 2;
    return {
      ...step,
      label: `Scout design audit (public and docs, ${String(shard)}/2)`,
      commands: goldenCommands("public,docs", 2, shard),
    };
  });
  return sizeTrainAudits(balanced);
}

/**
 * The pull-request subset: one workflow per touched surface (or parallel shards
 * for the larger app surface). Public and docs start the session backend for
 * their `/trpc` proxy. Each workflow checks its committed goldens.
 */
export function scoutDesignAuditPullRequestSteps(images: CiImages): CiStep[] {
  return SURFACES.flatMap(({ surface, label, inputs, shards }) =>
    Array.from({ length: shards }, (_, index) => {
      const shard = index + 1;
      const sharded = shards > 1;
      return {
        key: sharded
          ? `scout-design-audit-${surface}-${String(shard)}`
          : `scout-design-audit-${surface}`,
        label: sharded
          ? `${label} (${String(shard)}/${String(shards)})`
          : label,
        image: images.playwright,
        events: ["pull_request"],
        commands: goldenCommands(surface, shards, shard),
        timeoutMinutes: 45,
        resources: goldenTier(surface),
        volumes: AUDIT_VOLUMES,
        secrets: AUDIT_SECRETS,
        changed: { include: [...SHARED_INPUTS, ...inputs] },
      };
    }),
  );
}

/**
 * The complete audit, run as a workflow of the nightly extended request.
 *
 * It was a 16 GiB, 90-minute job under Buildkite: one Playwright worker per
 * shard (`playwright.config.ts`) because parallel browser contexts beside the
 * backend, the SPA and two Astro servers exceeded the pod's memory. The step
 * limit keeps that 16 GiB and the 90-minute bound leaves room for a cold run.
 */
export function scoutDesignAuditNightlyStep(images: CiImages): CiStep {
  return {
    key: SCOUT_DESIGN_AUDIT_NIGHTLY_KEY,
    label: "Scout design audit (nightly)",
    image: images.playwright,
    commands: diagnosticCommands(
      SCOUT_DESIGN_AUDIT_NIGHTLY_KEY,
      designAuditCommands({}),
    ),
    environment: TEST_ENGINE_INGEST_ENVIRONMENT,
    timeoutMinutes: 120,
    // One nightly request runs at a time, like the other nightly workflows.
    concurrency: { limit: 1, group: SCOUT_DESIGN_AUDIT_NIGHTLY_KEY },
    resources: NIGHTLY_TIER,
    volumes: AUDIT_VOLUMES,
    secrets: [...AUDIT_SECRETS, TEST_ENGINE_INGEST_TOKEN, ...HANDOFF_KEYS],
    dependsOn: [],
  };
}
