import { z } from "zod";
import type { Pipeline } from "#src/schemas.ts";
import type { CiImages } from "#src/images.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { ciImageSteps } from "#src/pipeline/lanes/ci-images.ts";
import { scoutSteps, githubReleaseStep } from "#src/pipeline/lanes/scout.ts";
import { BUN_CACHE, BUN_CACHE_CONTROL, UV_CACHE } from "#src/pipeline/cache.ts";
import { noWorkStep } from "#src/pipeline/completion.ts";
import {
  WORKSPACE_GOLDEN,
  WORKSPACE_GOLDEN_RAM,
  WORKSPACE_SEEDS,
  SEED_CONTROL,
} from "#src/pipeline/performance.ts";
import { GITHUB_DOWNLOAD } from "#src/pipeline/lanes/tofu.ts";
import { MEDIUM_TIER } from "#src/pipeline/tiers.ts";
import { shellQuote } from "#src/pipeline/shell/quote.ts";
import { MAINTENANCE_SOURCE_VARIABLE } from "#src/checkout/declared.ts";
import { goldenHistoryCommands } from "#src/pipeline/git-history.ts";

export const MaintenanceKindSchema = z.enum([
  "release-notes",
  "ci-images",
  "workspace-seeds",
  "workspace-golden",
  "workspace-golden-ram",
]);
export type MaintenanceKind = z.infer<typeof MaintenanceKindSchema>;

/** Only a signed default-branch manual request can request these credentials. */
export function maintenanceRequest(pipeline: Pipeline, defaultBranch: string) {
  const kind = pipeline.variables["CI_MAINTENANCE_KIND"];
  if (kind === undefined) return;
  if (
    pipeline.event !== "manual" ||
    pipeline.branch !== defaultBranch ||
    pipeline.ref !== `refs/heads/${defaultBranch}` ||
    Object.keys(pipeline.variables).some(
      (key) =>
        key.startsWith("TOFU_PLATFORM_") || key.startsWith("CI_EXTENDED_"),
    )
  )
    throw new Error(
      "Maintenance requires an exclusive default-branch manual request",
    );
  return MaintenanceKindSchema.parse(kind);
}

export async function maintenanceMode(
  pipeline: Pipeline,
  defaultBranch: string,
  ownerControlled: boolean,
  enabled: (manual: boolean) => Promise<boolean>,
) {
  let kind: MaintenanceKind | undefined;
  try {
    kind = maintenanceRequest(pipeline, defaultBranch);
  } catch {
    return { error: "invalid maintenance request", status: 400 } as const;
  }
  const active = await enabled(kind !== undefined);
  return kind !== undefined && (!active || !ownerControlled)
    ? ({
        error: "maintenance lane is not enabled for this request",
        status: 403,
      } as const)
    : { kind, enabled: active };
}

export function requestedMaintenanceSteps(
  images: CiImages,
  kind: MaintenanceKind,
  pipeline: Pipeline,
) {
  const expectedSource = pipeline.variables[MAINTENANCE_SOURCE_VARIABLE];
  return expectedSource === undefined || expectedSource === pipeline.commit
    ? maintenanceSteps(images, kind)
    : [
        {
          ...noWorkStep(images.base),
          key: "maintenance-superseded",
          label: "maintenance source superseded",
        },
      ];
}

/**
 * Woodpecker starts a manual pipeline at the branch tip, but main usually
 * advances before its pipelines finish. A request names the verified main
 * commit it was selected for in `variable`; while that commit is still the
 * verified one, the workflow runs against it in place of the tip. Any other
 * source leaves the tip in place, and the caller supersedes the request.
 */
export function requestedSourcePipeline(
  pipeline: Pipeline,
  variable: string,
  verifiedMain: string | undefined,
): Pipeline {
  const source = pipeline.variables[variable];
  return source !== undefined &&
    source === verifiedMain &&
    source !== pipeline.commit
    ? { ...pipeline, commit: source }
    : pipeline;
}

export function maintenanceSourcePipeline(
  pipeline: Pipeline,
  verifiedMain: string | undefined,
): Pipeline {
  return requestedSourcePipeline(
    pipeline,
    MAINTENANCE_SOURCE_VARIABLE,
    verifiedMain,
  );
}

/** A manual seed request cannot promote an unverified main revision. */
export async function eligibleMaintenanceSteps(
  images: CiImages,
  kind: MaintenanceKind,
  pipeline: Pipeline,
  verifiedSource: () => Promise<string | undefined>,
) {
  // A request whose source was not adopted is superseded, never failed: the
  // coordinator selects the newly verified source on its next tick.
  const expectedSource = pipeline.variables[MAINTENANCE_SOURCE_VARIABLE];
  if (expectedSource !== undefined && expectedSource !== pipeline.commit)
    return requestedMaintenanceSteps(images, kind, pipeline);
  if (
    (kind === "workspace-seeds" ||
      kind === "workspace-golden" ||
      kind === "workspace-golden-ram") &&
    (await verifiedSource()) !== pipeline.commit
  )
    return [
      {
        ...noWorkStep(images.base),
        key: "maintenance-unverified",
        label: "workspace seed source is not verified",
        // A successful no-work pipeline has no publisher receipt. Fail this
        // request so the coordinator can finish reconciling it and select the
        // next verified revision instead of retrying a missing receipt forever.
        commands: [
          "echo 'Workspace seed source is not verified' >&2",
          "exit 1",
        ],
      },
    ];
  return requestedMaintenanceSteps(images, kind, pipeline);
}

/** The manual refresh only rebuilds and pins; it registers no Delivery build, so it holds no publisher identity. */
function withoutDeliveryPublication(step: CiStep): CiStep {
  const { environment, secrets, ...rest } = step;
  const kept = Object.fromEntries(
    Object.entries(environment ?? {}).filter(
      ([name]) => name !== "DELIVERY_URL",
    ),
  );
  const grants = (secrets ?? []).filter(
    (grant) => grant.secret !== "ci-delivery-credentials",
  );
  return {
    ...rest,
    ...(Object.keys(kept).length === 0 ? {} : { environment: kept }),
    ...(grants.length === 0 ? {} : { secrets: grants }),
  };
}

export function maintenanceSteps(
  images: CiImages,
  kind: MaintenanceKind,
): CiStep[] {
  if (kind === "workspace-seeds") return workspaceSeedSteps(images);
  if (kind === "workspace-golden") return [workspaceGoldenStep(images)];
  if (kind === "workspace-golden-ram") return [workspaceGoldenRamStep(images)];
  const release = scoutSteps(images).find(
    (step) => step.key === "release-please",
  );
  const refreshes = ciImageSteps(images).filter((step) =>
    step.key.endsWith("-refresh"),
  );
  if (release === undefined || refreshes.length !== 2)
    throw new Error("Maintenance lane contract changed");
  const template =
    kind === "release-notes"
      ? release
      : refreshes[0] === undefined
        ? undefined
        : withoutDeliveryPublication(refreshes[0]);
  if (template === undefined) throw new Error("Missing maintenance template");
  return [
    {
      ...template,
      key: `maintenance-${kind}`,
      label: `maintenance: ${kind}`,
      dependsOn: [],
      commands:
        kind === "release-notes"
          ? release.commands.map((command) =>
              command === "bun --no-install scripts/release/release.ts"
                ? `${command} --phase release-notes`
                : command,
            )
          : [
              "MISE_TOOLCHAIN_SCOPE=automation . ci/scripts/toolchain.sh",
              "ci/scripts/bun-install.sh --frozen-lockfile --filter '@shepherdjerred/root-scripts' --production",
              "bun --no-install ci/scripts/images/refresh-ci-images.ts",
            ],
      timeoutMinutes: kind === "release-notes" ? 60 : 150,
      concurrency: { limit: 1, group: "ci-maintenance" },
      volumes: [BUN_CACHE, BUN_CACHE_CONTROL],
    },
  ];
}

function workspaceSeedCommands(
  profile: "verify" | "browser",
  image: string,
): string[] {
  return [
    `${profile === "browser" ? "MISE_TOOLCHAIN_SCOPE=postgres " : ""}. ci/scripts/toolchain.sh`,
    // The installer is dependency-free until it loads the publisher after install.
    "ci/scripts/bun-install.sh --frozen-lockfile --filter '@shepherdjerred/root-scripts' --filter '@shepherdjerred/woodpecker-config-extension'",
    `bun --no-install ci/scripts/publish-workspace-seed.ts install ${profile} ${shellQuote(image)}`,
    ...(profile === "verify"
      ? [
          "mise exec -- gradle -p packages/the-storm/plugin assemble compileTestJava --no-daemon --console=plain",
          "mise exec -- gradle -p packages/the-storm/client assemble compileTestJava --no-daemon --console=plain",
        ]
      : []),
    "mkdir -p /woodpecker/source-control",
    // Readers run as UID 1000; the seed writer's lock must remain accessible.
    "touch /woodpecker/source-control/seeds.lock && chmod 666 /woodpecker/source-control/seeds.lock",
    `flock -x /woodpecker/source-control/seeds.lock bun --no-install ci/scripts/publish-workspace-seed.ts publish ${profile} ${shellQuote(image)}`,
  ];
}

function workspaceSeedSteps(images: CiImages): CiStep[] {
  const volumes = [BUN_CACHE, BUN_CACHE_CONTROL, WORKSPACE_SEEDS, SEED_CONTROL];
  return [
    {
      key: "maintenance-workspace-seeds",
      label: "refresh immutable workspace seeds",
      image: images.base,
      commands: workspaceSeedCommands("verify", images.base),
      timeoutMinutes: 30,
      resources: MEDIUM_TIER,
      secrets: [GITHUB_DOWNLOAD],
      volumes,
      concurrency: { limit: 1, group: "ci-maintenance" },
      orderedSteps: [
        {
          key: "workspace-seed-browser",
          image: images.playwright,
          commands: [
            "git clone --no-hardlinks . /woodpecker/browser-seed",
            "cd /woodpecker/browser-seed",
            ...workspaceSeedCommands("browser", images.playwright),
          ],
          timeoutMinutes: 30,
          resources: MEDIUM_TIER,
          secrets: [GITHUB_DOWNLOAD],
          volumes,
        },
        {
          key: "workspace-seeds-result",
          image: images.base,
          commands: [
            `MISE_TOOLCHAIN_SCOPE=runtime . ci/scripts/toolchain.sh`,
            `bun --no-install ci/scripts/publish-workspace-seed.ts result verify ${shellQuote(images.base)}`,
          ],
          timeoutMinutes: 2,
          resources: MEDIUM_TIER,
        },
      ],
    },
  ];
}

/**
 * Project of The Storm's Python "learning" environment. Verify runs it through
 * `uv run --project ... --locked` (test, lint and typecheck tasks). A run whose
 * tasks miss the Turbo cache builds the environment first when it is missing.
 */
const LEARNING_PROJECT = "packages/the-storm/tools/learning";

/**
 * Installs a verified main checkout from scratch and copies it into the golden
 * claim, which Temporal then snapshots for new workspaces to clone. This
 * workspace may itself be a golden clone; removing every untracked file first
 * keeps an earlier generation's leftovers out of the next.
 *
 * The learning environment (CPU PyTorch, ONNX and their dependencies) is part
 * of the snapshot, so a verify workspace inherits it instead of writing it
 * again. Verify's own `uv run --locked` stays the correctness path: it syncs
 * the same locked set, which is a no-op while the lockfile still matches the
 * snapshot. Bytecode is compiled here too: otherwise the first import in every
 * workspace writes about 170 MB of `.pyc` files next to the packages.
 *
 * The step mounts the shared uv cache like verify does. uv picks the mise
 * toolchain's Python (the venv links to that install, not to
 * `UV_PYTHON_INSTALL_DIR`), and without `UV_LINK_MODE` it copies packages out of
 * the cache, so the venv's site-packages are self-contained. A workspace whose
 * interpreter link no longer resolves only makes `uv run --locked` rebuild the
 * environment, which is the cost this removes, never a failure.
 *
 * A failed `uv sync` fails the refresh and no golden is published. That is
 * deliberate: a required tool that cannot run is a broken contract to fix at
 * its source (the lockfile, the index, the cache claim), not to skip with a
 * fallback that would publish a golden without the environment.
 */
function workspaceGoldenStep(images: CiImages): CiStep {
  return {
    key: "maintenance-workspace-golden",
    label: "refresh the golden workspace",
    image: images.base,
    commands: [
      "git clean -ffdxq",
      ". ci/scripts/toolchain.sh",
      "ci/scripts/bun-install.sh --frozen-lockfile",
      `uv sync --project ${LEARNING_PROJECT} --locked --compile-bytecode`,
      ...goldenHistoryCommands(),
      "bun --no-install ci/scripts/publish-workspace-golden.ts",
    ],
    timeoutMinutes: 30,
    resources: MEDIUM_TIER,
    secrets: [GITHUB_DOWNLOAD],
    volumes: [BUN_CACHE, BUN_CACHE_CONTROL, UV_CACHE, WORKSPACE_GOLDEN],
    concurrency: { limit: 1, group: "ci-maintenance" },
  };
}

/**
 * Copies the published NVMe golden checkout into the RAM pool's golden claim,
 * which Temporal then snapshots for RAM workspaces to clone: ZFS clones only
 * within a pool. Nothing is installed into the copy, so it is exactly the
 * tree NVMe workspaces start from. The installer only loads the publisher.
 */
function workspaceGoldenRamStep(images: CiImages): CiStep {
  return {
    key: "maintenance-workspace-golden-ram",
    label: "seed the RAM golden workspace",
    image: images.base,
    commands: [
      "MISE_TOOLCHAIN_SCOPE=runtime . ci/scripts/toolchain.sh",
      "ci/scripts/bun-install.sh --frozen-lockfile --filter '@shepherdjerred/woodpecker-config-extension'",
      "bun --no-install ci/scripts/publish-workspace-golden-ram.ts",
    ],
    timeoutMinutes: 20,
    resources: MEDIUM_TIER,
    secrets: [GITHUB_DOWNLOAD],
    volumes: [
      BUN_CACHE,
      BUN_CACHE_CONTROL,
      WORKSPACE_GOLDEN,
      WORKSPACE_GOLDEN_RAM,
    ],
    concurrency: { limit: 1, group: "ci-maintenance" },
  };
}

/** Artifact publication retains verification while refresh work runs separately. */
export function separateMaintenance(steps: readonly CiStep[]): CiStep[] {
  return steps
    .filter(
      (step) =>
        !["ci-base-refresh", "ci-playwright-refresh"].includes(step.key),
    )
    .map((step) => {
      if (step.key === "helm-push")
        return {
          ...step,
          // Charts consume committed pins and this pipeline's image handoff.
          // Refresh workflows create separate PRs; their workspaces are isolated.
          dependsOn: ["images"],
        };
      return step.key === "release-please" ? githubReleaseStep(step) : step;
    });
}
