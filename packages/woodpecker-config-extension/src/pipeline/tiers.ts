import type { CiStep, ResourceTier } from "#src/pipeline/model.ts";

/**
 * Resource requests govern Kueue admission on the CI node. Limits still bound
 * each container after admission.
 *
 * Requests are sized from measured usage, a deliberate slight overcommit:
 * memory at the lane's p90 per-pod peak working set (tmpfs pages included),
 * CPU at the p50 lifetime average for CPU-heavy lanes and the p90 peak for
 * light ones (CPU is compressible). Limits are unchanged; they stay the OOM
 * backstop above the request. Each tier records its measurement: 14 days of
 * Woodpecker pods in `woodpecker-ci`, grouped by `ci.sjer.red/step-key`,
 * measured 2026-11-26. Over that window liskov had no OOM kills, no kubelet
 * evictions, and at least 48.8 GiB of memory available.
 */

/**
 * Heavy steps that are not the Turbo graph: site builds, the Scout site
 * archive, and publish.
 *
 * Measured 2026-11-26 (740 pods): memory p90 2.6 GiB, max 3.3 GiB; CPU p90
 * peak 0.9 cores. The limits keep headroom for a cold heavy build, and the
 * other heavy tiers below inherit them.
 */
export const VERIFY_TIER: ResourceTier = {
  cpuRequest: "1",
  cpuLimit: "12",
  memoryRequest: "3Gi",
  memoryLimit: "24Gi",
  ephemeralStorageRequest: "2Gi",
  ephemeralStorageLimit: "40Gi",
};

/**
 * The full Turbo verify graph.
 *
 * Measured 2026-11-26 (1,651 RAM-scratch pods, tmpfs included): memory p50
 * 10.9 GiB, p90 19.7 GiB, p99 31.6 GiB, max 35.9 GiB; lifetime-average CPU p50
 * 5.6 cores, peak p90 11.6 cores; duration p50 4 min, p90 8.5 min. Half of
 * each pod's life sits below about 6 GiB, so peaks rarely coincide. Measured
 * again over the 14 days to 2026-12-04 (2,067 pods): peak memory p50 12.0
 * GiB, p90 20.7 GiB, p99 32.6 GiB.
 *
 * Memory is requested at the measured p90. CPU is what bounds how many
 * verify pods run at once, and liskov saturates on CPU before memory. While
 * a temporary policy halved CPU requests of 4 or more, five verify pods fit
 * the queue at once: liskov CPU went from 22-38% busy to 79-93% busy and CPU
 * pressure ("some") from about 5% to 43-49%, and unrelated PRs timed out on
 * tight-deadline steps.
 *
 * 7 cores fits three verify pods in the 23-CPU compute queue (21) and never
 * four (28), with 2 CPU left for clone pods and small steps beside them. At 8
 * cores the 21-CPU queue fitted only two: over the 2026-12-03 04:00-12:00Z
 * burst 177 ready-PR and main verify pods waited p50 24 and p90 40 minutes to
 * start, while liskov averaged 20 of 32 cores busy. A running verify used 6.7
 * cores on average (lifetime average per pod: p50 7.8, p90 9.3), so the
 * request stays near measured use, well above the halved 4. Three at once
 * load liskov about as the 23-CPU queue did on 2026-11-28 with two verify
 * pods and more small steps: 87% busy, 36% CPU pressure, no restarts or OOM
 * kills.
 */
export const TURBO_VERIFY_TIER: ResourceTier = {
  ...VERIFY_TIER,
  cpuRequest: "7",
  memoryRequest: "20Gi",
};

/**
 * Main pushes usually reuse the train's cache. Across 81 pushes the median
 * lifetime average was 2.5 CPU and p90 was 4.2, versus 6.9 and 9.7 on trains.
 * Keep room for a cold graph, including all hard limits and tmpfs headroom.
 * Primary and Apps averaged a median 1.9 and 1.3 CPU. Media stays at 3.
 */
export function mainPushResources({
  key,
  resources,
}: Pick<CiStep, "key" | "resources">): ResourceTier {
  if (key === "verify") {
    return { ...resources, cpuRequest: "5", memoryRequest: "16Gi" };
  }
  if (key === "playwright-e2e" || key === "playwright-apps-e2e") {
    return { ...resources, cpuRequest: "2500m" };
  }
  return resources;
}

/**
 * Leaf-scope PR verify tier: a pull request touching at most two small leaf
 * packages with no root, toolchain, or high-fan-out edits. Turbo hits its
 * remote cache for almost the entire graph, so the pod needs half the Kueue
 * admission reservation (`4 CPU / 10Gi`) while retaining `VERIFY_TIER`'s full
 * hard limits (`12 CPU / 24Gi`, or `36Gi` with RAM scratch) as the burst and
 * OOM backstop.
 *
 * Inside `ClusterQueue/woodpecker` (`23 CPU / 64Gi`), this raises concurrent
 * leaf PR `verify` capacity from 3 pods (`21 CPU / 60Gi`) to 5 pods
 * (`20 CPU / 50Gi`), or 1 full `main`/heavy `verify` (`7 CPU / 20Gi`) beside
 * 4 leaf PR `verify` pods (`16 CPU / 40Gi`, total `23 CPU / 60Gi`).
 */
export const TURBO_VERIFY_LEAF_TIER: ResourceTier = {
  ...VERIFY_TIER,
  cpuRequest: "4",
  memoryRequest: "10Gi",
};

/** Maximum distinct `packages/<pkg>` directories allowed on the leaf verify tier. */
export const MAX_LEAF_VERIFY_PACKAGES = 2;

/**
 * GitHub's PR files API caps responses at 300 entries (matching
 * `github-compare.ts`). Treat lists at or above that threshold as potentially
 * truncated and fail closed to `TURBO_VERIFY_TIER`.
 */
export const MAX_LEAF_VERIFY_FILES = 300;

/**
 * Packages that must stay on full `TURBO_VERIFY_TIER` even in a 1-2 package PR:
 * - heavy toolchains or large multi-workspace builds (Gradle, Rust, .NET, Go,
 *   Swift, Starlight docs, cdk8s/OpenTofu, multi-package apps);
 * - shared workspace libraries, configs, and lint packages whose edits fan out
 *   into many downstream packages or into `homelab`, `scout-for-lol`,
 *   `the-storm`, `tasknotes-windows`, `media`, or `arcade`.
 */
export const NON_LEAF_VERIFY_PACKAGES: ReadonlySet<string> = new Set([
  // Heavy-toolchain / multi-workspace / large builds
  "arcade",
  "charts",
  "ci-cache",
  "discord-plays-mario-kart",
  "discord-plays-pokemon",
  "discord-plays-web",
  "docs",
  "facet-protocol",
  "glitter-boys-launcher",
  "homelab",
  "homelab-cdktn",
  "macos-cross-compiler",
  "media",
  "scout-for-lol",
  "tasknotes-apple",
  "tasknotes-macos",
  "tasknotes-server",
  "tasknotes-windows",
  "temporal",
  "terraform-provider-asuswrt",
  "the-storm",
  "ts-mc-docs",
  "windows-cross-compiler",
  // Shared workspace libraries, configs, lint packages, and transitive fan-out
  // into heavy packages (homelab, scout-for-lol, the-storm, toolkit, media)
  "analytics",
  "analytics-client",
  "architecture",
  "artifacts",
  "astro-opengraph-images",
  "bugsink-config",
  "code-review",
  "config",
  "console-client",
  "console-server",
  "console-ui",
  "delivery",
  "design-system",
  "discord-plays-core",
  "discord-stream-lifecycle",
  "discord-video-stream",
  "errors",
  "eslint-config",
  "experiments",
  "feature-flags",
  "flags",
  "incidents",
  "llm-models",
  "llm-observability",
  "llm-runtime",
  "loaded",
  "mail",
  "mc-build",
  "mc-harness",
  "native-release",
  "ops-clients",
  "ops-model",
  "oxlint-config",
  "s3-signed-request",
  "script-kit",
  "storm-theme",
  "temporal-observability",
  "test-postgres",
  "text",
  "toolkit",
  "tracker",
  "unix-socket-daemon",
  "version-catalog",
  "voice-assistant",
  "woodpecker-config-extension",
]);

/**
 * Conservative, fail-closed predicate deciding whether a pipeline may run
 * `verify` on `TURBO_VERIFY_LEAF_TIER` instead of full `TURBO_VERIFY_TIER`.
 *
 * Requires an explicit normalized `"pull_request"` event (never `"push"` or
 * `"manual"` on `main`), a non-empty non-truncated changed-file list, every
 * changed path under `packages/<pkg>/...` with no traversal segments, at most
 * two distinct packages touched, and none in `NON_LEAF_VERIFY_PACKAGES`.
 */
export function isLeafVerifyPr(
  event: string,
  changedFiles: readonly string[],
): boolean {
  if (event !== "pull_request") return false;
  if (
    changedFiles.length === 0 ||
    changedFiles.length >= MAX_LEAF_VERIFY_FILES
  ) {
    return false;
  }
  const touchedPackages = new Set<string>();
  for (const file of changedFiles) {
    if (file.includes("\\")) return false;
    const segments = file.split("/");
    if (
      segments.length < 3 ||
      segments[0] !== "packages" ||
      segments.some(
        (segment) => segment === "" || segment === "." || segment === "..",
      )
    ) {
      return false;
    }
    const pkg = segments[1];
    if (pkg === undefined || NON_LEAF_VERIFY_PACKAGES.has(pkg)) {
      return false;
    }
    touchedPackages.add(pkg);
    if (touchedPackages.size > MAX_LEAF_VERIFY_PACKAGES) {
      return false;
    }
  }
  return true;
}

/** Select the `verify` resource tier, failing closed to `TURBO_VERIFY_TIER`. */
export function verifyResourceTier(
  event: string,
  changedFiles: readonly string[],
): ResourceTier {
  return isLeafVerifyPr(event, changedFiles)
    ? TURBO_VERIFY_LEAF_TIER
    : TURBO_VERIFY_TIER;
}

/**
 * PR release rehearsals run sequential commands, not the full Turbo graph.
 *
 * Measured 2026-11-26 (785 pods): memory p90 0.54 GiB, max 0.8 GiB; CPU p90
 * peak 0.55 cores. Keep the heavy tier's limits for an unexpectedly expensive
 * rehearsal.
 */
export const PR_DRY_RUN_TIER: ResourceTier = {
  ...VERIFY_TIER,
  cpuRequest: "500m",
  memoryRequest: "1Gi",
};

/**
 * Image orchestration runs the build on the separate BuildKit service. The
 * Woodpecker container only prepares inputs, starts the build, and records
 * pins.
 *
 * Measured 2026-11-26 (458 pods): memory p90 0.19 GiB, max 1.1 GiB; CPU p90
 * peak 0.4 cores. The build's own memory is buildkitd's, outside Kueue. The
 * heavy tier's hard limits are retained.
 */
export const IMAGE_ORCHESTRATION_TIER: ResourceTier = {
  ...VERIFY_TIER,
  cpuRequest: "500m",
  memoryRequest: "512Mi",
};

/**
 * Thin deploy/publish/report steps whose work is seconds even cold.
 *
 * Measured 2026-11-26 (652 pods): memory p90 0.1 GiB; CPU p90 peak 0.25
 * cores. Limits stay high so a cold-cache burst still gets real CPU.
 */
export const LIGHT_TIER: ResourceTier = {
  cpuRequest: "250m",
  cpuLimit: "7",
  memoryRequest: "512Mi",
  memoryLimit: "12Gi",
  ephemeralStorageRequest: "1Gi",
  ephemeralStorageLimit: "20Gi",
};

/**
 * The Git checkout container that runs before every step.
 *
 * Measured 2026-11-26 (8,993 pods): memory p90 1.6 GiB, max 2.5 GiB, mostly
 * Git's packfile and worktree pages; median duration 15 seconds. The
 * preparation containers around it stay on `LIGHT_TIER`.
 */
export const CHECKOUT_TIER: ResourceTier = {
  ...LIGHT_TIER,
  memoryRequest: "2Gi",
};

/**
 * Four trusted, checkout-free gate slots fit in the dedicated Kueue reserve,
 * which is sized to these requests and holds no compute work: 4 x 128Mi is
 * the gate queue's 512Mi.
 *
 * Measured 2026-11-26 (1,165 pods): memory max 0.02 GiB; peak 5.8 MiB in a
 * later sample. 128Mi keeps the reserve small, since liskov's memory budget
 * states its overcommit beside the RAM workspace pool; the 1Gi limit stays the
 * backstop.
 */
export const GATE_TIER: ResourceTier = {
  cpuRequest: "250m",
  cpuLimit: "1",
  memoryRequest: "128Mi",
  memoryLimit: "1Gi",
  ephemeralStorageRequest: "1Gi",
  ephemeralStorageLimit: "2Gi",
};

/**
 * Medium steps: a single package's build and test on a cold cache.
 *
 * Measured 2026-11-26 (1,207 pods outside the storm smoke test, which has its
 * own tier): tofu-validate is the largest, with memory p90 1.9 GiB and max 2.3
 * GiB; every other lane stays below 1.5 GiB. CPU p90 peak is below 1.5 cores.
 */
export const MEDIUM_TIER: ResourceTier = {
  cpuRequest: "1",
  cpuLimit: "7",
  memoryRequest: "2Gi",
  memoryLimit: "12Gi",
  ephemeralStorageRequest: "2Gi",
  ephemeralStorageLimit: "40Gi",
};

/**
 * Scanner steps: third-party images that read the tree and exit.
 *
 * Measured 2026-11-26 (1,234 pods): semgrep memory p90 1.2 GiB, max 1.8 GiB;
 * trivy max 0.4 GiB; CPU p90 peak 0.3 cores. These lanes are advisory, so
 * the limits stay tight.
 */
export const SCANNER_TIER: ResourceTier = {
  cpuRequest: "250m",
  cpuLimit: "2",
  memoryRequest: "1536Mi",
  memoryLimit: "4Gi",
  ephemeralStorageRequest: "1Gi",
  ephemeralStorageLimit: "10Gi",
};

/**
 * Bounded steps: a single tool doing one job in a third-party image.
 *
 * Measured 2026-11-26 (637 pods): memory p90 0.75 GiB, max 1.1 GiB; CPU p90
 * peak 0.35 cores. Tighter limits than MEDIUM because these lanes have a
 * known, small working set and no turbo graph behind them.
 */
export const CONTAINED_TIER: ResourceTier = {
  cpuRequest: "500m",
  cpuLimit: "2",
  memoryRequest: "1Gi",
  memoryLimit: "4Gi",
  ephemeralStorageRequest: "2Gi",
  ephemeralStorageLimit: "8Gi",
};

/**
 * Browser steps: headless Chromium plus the app under test.
 *
 * Measured 2026-11-26 (1,357 RAM-scratch pods, tmpfs included): memory p90
 * 3.2 GiB, max 4.4 GiB; lifetime-average CPU p50 2.0 cores, peak p90 5.0
 * cores. The existing hard limits are retained.
 *
 * Memory is requested at the measured p90, but CPU stays at 3 cores, above
 * the 2.0-core lifetime average, for the same reason as `TURBO_VERIFY_TIER`:
 * liskov saturates on CPU first (79-93% busy with halved requests, against
 * 22-38% before), and playwright-e2e timed out at 30 minutes.
 */
export const BROWSER_TIER: ResourceTier = {
  cpuRequest: "3",
  cpuLimit: "8",
  memoryRequest: "4Gi",
  memoryLimit: "12Gi",
  ephemeralStorageRequest: "2Gi",
  ephemeralStorageLimit: "20Gi",
};

/**
 * A step's services -- the databases and daemons it talks to by hostname.
 *
 * Each is its own pod, admitted by Kueue before its step, so its request is
 * reserved for as long as the step waits for quota. Kept small for that
 * reason: `check-ci-admission-budget.ts` proves that every in-flight
 * workflow's admitted services together can never starve a step.
 *
 * Measured 2026-11-26 (1,420 pods: tempo, minio, the storm brain): memory p90
 * 0.22 GiB, max 0.28 GiB; CPU p90 peak 0.01 cores.
 */
export const SERVICE_TIER: ResourceTier = {
  cpuRequest: "100m",
  cpuLimit: "2",
  memoryRequest: "256Mi",
  memoryLimit: "2Gi",
  ephemeralStorageRequest: "1Gi",
  ephemeralStorageLimit: "5Gi",
};
