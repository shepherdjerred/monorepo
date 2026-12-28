import type { CiStep, ResourceTier } from "#src/pipeline/model.ts";
import {
  CONTAINED_TIER,
  LIGHT_TIER,
  SCANNER_TIER,
} from "#src/pipeline/tiers.ts";

/**
 * Tiers whose PR workflows the `pr-light` agent pool takes: thin steps,
 * third-party scanners and single-tool contained checks. Each requests at
 * most 500m CPU and 1.5Gi, and their lanes finish in about a minute. Their
 * limits are not all tight: `LIGHT_TIER` keeps 7 CPU / 12Gi so a cold cache
 * still gets real CPU, while the scanner and contained tiers cap at 2 CPU /
 * 4Gi. Admission reserves requests only. Every other tier -- verify, browser,
 * medium builds, the dry-run rehearsal with its 12 CPU / 24Gi limits -- stays
 * in `pr`.
 */
const PR_LIGHT_TIERS: readonly ResourceTier[] = [
  LIGHT_TIER,
  SCANNER_TIER,
  CONTAINED_TIER,
];

/** A tier is its whole shape: requests and the limits that bound them. */
function sameTier(left: ResourceTier, right: ResourceTier): boolean {
  return (
    left.cpuRequest === right.cpuRequest &&
    left.cpuLimit === right.cpuLimit &&
    left.memoryRequest === right.memoryRequest &&
    left.memoryLimit === right.memoryLimit &&
    left.ephemeralStorageRequest === right.ephemeralStorageRequest &&
    left.ephemeralStorageLimit === right.ephemeralStorageLimit
  );
}

/**
 * A short, service-free check: no services, and every container -- the
 * workflow's own and each ordered one -- in a light, scanner or contained
 * tier. Anything that raises a request (RAM scratch, a heavier tier) or adds
 * a service falls out of the pool on its own.
 *
 * `check-ci-admission-budget.ts` proves every `pr-light` slot fits its
 * reserved Kueue queue at once with the largest such container or the
 * checkout before it, so a light workflow waits only for one of its own slots.
 */
export function isPrLightWorkflow(step: CiStep): boolean {
  return (
    (step.services?.length ?? 0) === 0 &&
    [step, ...(step.orderedSteps ?? [])].every((command) =>
      PR_LIGHT_TIERS.some((tier) => sameTier(command.resources, tier)),
    )
  );
}

export type RoutingContext = {
  readonly event: string;
  readonly branch: string;
  readonly defaultBranch: string;
  readonly draft: boolean;
  /** A Temporal-dispatched maintenance request (`CI_MAINTENANCE_KIND`). */
  readonly maintenance?: boolean;
  /** A manual performance benchmark or lane reproduction. */
  readonly canary?: boolean;
  /** The manual extended test tier (`CI_EXTENDED_REQUEST`) on the default branch. */
  readonly extended?: boolean;
  /** A trusted `merge-train/*` verification push. */
  readonly mergeTrain?: boolean;
  /** `woodpecker-ram-workspace-enabled`: give the workspace-heavy steps a RAM workspace. */
  readonly ramWorkspace?: boolean;
};

/**
 * The workflows given a RAM workspace, chosen for the workspace writes they
 * would otherwise put on the CI pool drive: verify's build outputs, the
 * static-site builds and OpenTofu validation's regenerated provider bindings.
 * With the flag on they run on the RAM workspace agents, whose claims the
 * homelab routing policy keeps on liskov's RAM pool or, explicitly, moves to
 * NVMe.
 */
export const RAM_WORKSPACE_STEP_KEYS: ReadonlySet<string> = new Set([
  "verify",
  "sites",
  "scout-site-archives",
  "tofu-validate",
]);

/** Agent pools whose workspace claims ask for the RAM pool. */
const RAM_WORKSPACE_POOLS: ReadonlySet<string> = new Set([
  "pr-ram",
  "main-ram",
]);

/** Whether a routed workflow runs on a RAM workspace agent. */
export function onRamWorkspace(step: CiStep): boolean {
  return RAM_WORKSPACE_POOLS.has(step.agentLabels?.["ci-pool"] ?? "");
}

type Lane = {
  readonly main: boolean;
  readonly mergeTrain: boolean;
  readonly maintenance: boolean;
  readonly background: boolean;
  readonly ramWorkspace: boolean;
};

// Two full trains can use all eight general PR slots until train-gates
// finishes. The longer Scout audits can start together while main publishes.
// The shorter docs audit stays on main. Draft preflight uses pr-light.
const TRAIN_PR_WORKFLOWS: ReadonlySet<string> = new Set([
  "train-gates",
  "scout-design-audit-app-1",
  "scout-design-audit-app-2",
  "scout-design-audit-public",
]);

function trainAgentPool(step: CiStep, ram: boolean): string {
  if (TRAIN_PR_WORKFLOWS.has(step.key)) return "pr";
  if (
    (step.key === "semgrep" || step.key === "trivy") &&
    isPrLightWorkflow(step)
  ) {
    return "pr-light";
  }
  if (!ram) return "main";
  return step.key === "verify" ? "pr-ram" : "main-ram";
}

/**
 * The agent pool for a workflow outside the gate reserve.
 *
 * Maintenance has its own one-slot agent, so the golden workspace refresh
 * never waits behind the PR backlog in the `pr` agent's first-in-first-out
 * queue. Its pods still share the compute quota. Benchmarks, reproductions
 * and the extended tier stay in the PR pool.
 *
 * Short, service-free PR checks get `pr-light` for the same reason: in `pr` a
 * one-minute scanner waited behind every verify holding a slot while Kueue
 * gated it. Trusted trains share that reserve for eligible scanners only.
 *
 * Train verification shares the PR RAM pool. A train replaces several PR
 * verifies and can otherwise wait behind main's site archives. Both pools
 * use the same compute queue. Background work keeps its NVMe workspace.
 */
function agentPool(step: CiStep, lane: Lane): string {
  const ram =
    lane.ramWorkspace &&
    !lane.background &&
    RAM_WORKSPACE_STEP_KEYS.has(step.key);
  if (lane.main) return ram ? "main-ram" : "main";
  if (lane.mergeTrain) return trainAgentPool(step, ram);
  if (lane.maintenance) return "maintenance";
  if (ram) return "pr-ram";
  return !lane.background && isPrLightWorkflow(step) ? "pr-light" : "pr";
}

/** Agent pools and Kueue priority are separate from production pod priority. */
export function routeSteps(
  steps: readonly CiStep[],
  context: RoutingContext,
  trustedGateImage?: string,
): CiStep[] {
  // Background work runs on the default branch yet must never take main's
  // reserved agent capacity. Benchmarks, reproductions and the extended tier
  // must not outrank a ready pull request either: they are admitted at the
  // lowest priority.
  //
  // Maintenance is admitted at main's priority instead. Its own agent removes
  // the wait for a slot, but at draft priority its pods would still sit in
  // the compute queue behind a standing backlog of ready PR pods. That is
  // safe to skip: maintenance is rare (one to a few runs a day), its pool
  // caps it at one concurrent workflow, and Kueue preemption is off, so it
  // only moves ahead of waiting work and never evicts running work. The
  // golden workspace refresh it carries is also CI's largest SSD-write lever.
  const maintenance = context.maintenance === true;
  const background =
    maintenance || context.canary === true || context.extended === true;
  const main =
    !background &&
    (context.event === "push" || context.event === "manual") &&
    context.branch === context.defaultBranch;
  const mergeTrain = !background && context.mergeTrain === true;
  const priority =
    main || maintenance || mergeTrain
      ? "ci-main"
      : background || context.draft
        ? "ci-draft"
        : "ci-ready";
  return steps.map((step) => {
    if (step.backend === "local") return step;
    const gate =
      trustedGateImage !== undefined &&
      step.image === trustedGateImage &&
      step.key === "ci-complete";
    if (gate && (step.skipClone !== true || (step.services?.length ?? 0) > 0)) {
      throw new Error(
        `${step.key}: reserved gate capacity requires no checkout or services`,
      );
    }
    const pool = gate
      ? "completion"
      : agentPool(step, {
          main,
          mergeTrain,
          maintenance,
          background,
          ramWorkspace: context.ramWorkspace === true,
        });
    return {
      ...step,
      agentLabels: {
        ...step.agentLabels,
        "ci-pool": pool,
        // Workflow labels reach clone, service, and command pods. The agent
        // fixes the queue label so a workflow cannot borrow another reserve.
        "kueue.x-k8s.io/priority-class": priority,
      },
    };
  });
}
