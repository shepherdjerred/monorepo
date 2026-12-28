import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import {
  isPrLightWorkflow,
  onRamWorkspace,
  RAM_WORKSPACE_STEP_KEYS,
  routeSteps,
  type RoutingContext,
} from "#src/pipeline/routing.ts";
import { completionStep, noWorkStep } from "#src/pipeline/completion.ts";
import { draftPreflightStep } from "#src/pipeline/draft.ts";
import { prGateSteps } from "#src/pipeline/lanes/pr-gates.ts";
import { trainGatesStep } from "#src/pipeline/lanes/train-gates.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { buildPipelineSteps } from "#src/pipeline/steps.ts";
import { emitWorkflow, RAM_WORKSPACE_ENOSPC_TRAP } from "#src/pipeline/emit.ts";
import {
  GATE_TIER,
  LIGHT_TIER,
  MEDIUM_TIER,
  SCANNER_TIER,
  SERVICE_TIER,
} from "#src/pipeline/tiers.ts";
import { substitute } from "./envsubst.ts";
import { TEST_IDENTITY, TEST_IMAGES } from "./identity.ts";

const EmittedSteps = z.object({
  steps: z.array(z.object({ commands: z.array(z.string()) })),
});

const image = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"c".repeat(64)}`;
const context: RoutingContext = {
  event: "pull_request",
  branch: "main",
  defaultBranch: "main",
  draft: false,
};
const steps = buildPipelineSteps({
  images: TEST_IMAGES,
  changedBase: "",
});
const verify = steps.find((step) => step.key === "verify");
if (verify === undefined) throw new Error("missing gate fixtures");
const complete = completionStep([verify], image, "/app");

describe("agent pool routing", () => {
  test("prGateSteps no longer emits codex-review-gate", () => {
    expect(
      prGateSteps(TEST_IMAGES).find((step) => step.key === "codex-review-gate"),
    ).toBeUndefined();
    expect(
      steps.find((step) => step.key === "codex-review-gate"),
    ).toBeUndefined();
  });

  test("keeps a PR targeting main in the PR pool", () => {
    expect(routeSteps([verify], context, image)[0]?.agentLabels).toEqual({
      "ci-pool": "pr",
      "kueue.x-k8s.io/priority-class": "ci-ready",
    });
  });

  test.each(["push", "manual"])(
    "routes a default-branch %s to main",
    (event) => {
      expect(
        routeSteps([verify], { ...context, event }, image)[0]?.agentLabels,
      ).toEqual({
        "ci-pool": "main",
        "kueue.x-k8s.io/priority-class": "ci-main",
      });
      expect(
        routeSteps([verify], { ...context, event, branch: "feature" }, image)[0]
          ?.agentLabels?.["ci-pool"],
      ).toBe("pr");
    },
  );

  test.each([{ canary: true }, { extended: true }])(
    "keeps default-branch background work %j in the PR pool at draft priority",
    (background) => {
      for (const event of ["manual", "push"]) {
        expect(
          routeSteps([verify], { ...context, event, ...background }, image)[0]
            ?.agentLabels,
        ).toEqual({
          "ci-pool": "pr",
          "kueue.x-k8s.io/priority-class": "ci-draft",
        });
      }
    },
  );

  /**
   * The `pr` agent's first-in-first-out queue held the golden workspace
   * refresh for hours behind the PR backlog. Maintenance has its own agent,
   * and is admitted ahead of waiting ready PR pods at main's priority.
   */
  test("routes Temporal maintenance to its own pool at main priority", () => {
    for (const event of ["manual", "push"]) {
      for (const draft of [false, true]) {
        expect(
          routeSteps(
            [verify],
            { ...context, event, draft, maintenance: true },
            image,
          )[0]?.agentLabels,
        ).toEqual({
          "ci-pool": "maintenance",
          "kueue.x-k8s.io/priority-class": "ci-main",
        });
      }
    }
  });

  test("uses draft priority without changing the verification graph", () => {
    const routed = routeSteps(steps, { ...context, draft: true }, image);
    expect(routed.map((step) => step.key)).toEqual(
      steps.map((step) => step.key),
    );
    expect(
      routed.every(
        (step) =>
          step.agentLabels?.["kueue.x-k8s.io/priority-class"] === "ci-draft",
      ),
    ).toBe(true);
  });

  test("reserves a checkout-free slot for completion", () => {
    const routed = routeSteps([complete], context, image);
    expect(routed.map((step) => step.agentLabels?.["ci-pool"])).toEqual([
      "completion",
    ]);
    for (const step of routed) {
      expect(step.resources).toEqual(GATE_TIER);
      expect(parse(emitWorkflow(step, TEST_IDENTITY))).toMatchObject({
        skip_clone: true,
        workspace: { base: "/woodpecker", path: "." },
        labels: {
          backend: "kubernetes",
          "kueue.x-k8s.io/priority-class": "ci-ready",
        },
      });
    }
  });

  test("keeps non-trusted completion and unrelated no-ops out of gate slots", () => {
    const fallback = completionStep([verify], TEST_IMAGES.base, "/workspace");
    const routed = routeSteps(
      [fallback, noWorkStep(TEST_IMAGES.base), noWorkStep(image)],
      context,
      image,
    );
    // Light-tier and service-free, so the light pool rather than a gate.
    expect(routed.map((step) => step.agentLabels?.["ci-pool"])).toEqual([
      "pr-light",
      "pr-light",
      "pr-light",
    ]);
  });

  test("rejects checkout or services in a reserved gate", () => {
    expect(() =>
      routeSteps([{ ...complete, skipClone: false }], context, image),
    ).toThrow("no checkout or services");
    expect(() =>
      routeSteps(
        [
          {
            ...complete,
            services: [{ name: "service", image, resources: GATE_TIER }],
          },
        ],
        context,
        image,
      ),
    ).toThrow("no checkout or services");
  });

  test("preserves native agent routing", () => {
    const native = {
      ...verify,
      backend: "local" as const,
      agentLabels: { hostname: "jobs" },
    };
    expect(routeSteps([native], context, image)[0]).toBe(native);
  });
});

const pools = (routed: readonly CiStep[]) =>
  Object.fromEntries(
    routed.map((step) => [step.key, step.agentLabels?.["ci-pool"]]),
  );

/**
 * In `pr`, a one-minute scanner waited for a slot behind every verify that
 * held one while Kueue gated it. Light, scanner and contained checks with no
 * services take their own pool; everything heavier stays in `pr`.
 */
describe("pr-light agent pool routing", () => {
  const prSteps = [...steps, draftPreflightStep(TEST_IMAGES)].filter(
    (step) => step.defaultBranchOnly !== true,
  );

  test("takes the light, scanner and contained PR checks of the real graph", () => {
    expect(pools(routeSteps(prSteps, context, image))).toEqual({
      verify: "pr",
      trivy: "pr-light",
      semgrep: "pr-light",
      "alert-dashboard-sqlite": "pr",
      "resume-build": "pr",
      "tofu-validate": "pr",
      "pr-dryrun": "pr",
      "scout-design-audit-public": "pr",
      "scout-design-audit-docs": "pr",
      "scout-design-audit-app-1": "pr",
      "scout-design-audit-app-2": "pr",
      "draft-preflight": "pr-light",
    });
  });

  test("keeps the light pool's Kueue priority by PR state", () => {
    const [trivy] = routeSteps(
      prSteps.filter((step) => step.key === "trivy"),
      { ...context, draft: true },
      image,
    );
    expect(trivy?.agentLabels).toEqual({
      "ci-pool": "pr-light",
      "kueue.x-k8s.io/priority-class": "ci-draft",
    });
  });

  test("leaves services, heavier containers and raised requests in pr", () => {
    const trivy = prSteps.find((step) => step.key === "trivy");
    if (trivy === undefined) throw new Error("missing trivy fixture");
    const service = { name: "db", image, resources: SERVICE_TIER };
    const routed = routeSteps(
      [
        { ...trivy, key: "with-service", services: [service] },
        {
          ...trivy,
          key: "with-medium-container",
          orderedSteps: [{ ...trivy, key: "build", resources: MEDIUM_TIER }],
        },
        {
          ...trivy,
          key: "with-raised-request",
          resources: { ...SCANNER_TIER, memoryRequest: "4Gi" },
        },
        {
          ...trivy,
          key: "light-ordered",
          orderedSteps: [{ ...trivy, key: "next", resources: LIGHT_TIER }],
        },
      ],
      context,
      image,
    );
    expect(pools(routed)).toEqual({
      "with-service": "pr",
      "with-medium-container": "pr",
      "with-raised-request": "pr",
      "light-ordered": "pr-light",
    });
  });

  test("leaves main pushes and background work out of it", () => {
    const light = prSteps.filter((step) => isPrLightWorkflow(step));
    expect(light.map((step) => step.key)).toEqual([
      "trivy",
      "semgrep",
      "draft-preflight",
    ]);
    const route = (overrides: Partial<RoutingContext>) =>
      new Set(
        routeSteps(light, { ...context, ...overrides }, image).map(
          (step) => step.agentLabels?.["ci-pool"],
        ),
      );
    expect(route({ event: "push" })).toEqual(new Set(["main"]));
    expect(route({ event: "manual", maintenance: true })).toEqual(
      new Set(["maintenance"]),
    );
    expect(route({ event: "manual", canary: true })).toEqual(new Set(["pr"]));
    expect(route({ event: "manual", extended: true })).toEqual(new Set(["pr"]));
  });
});

/** What Woodpecker hands each container after its substitution. */
function containers(step: CiStep) {
  return EmittedSteps.parse(
    parse(substitute(emitWorkflow(step, TEST_IDENTITY))),
  ).steps;
}

describe("RAM workspace routing", () => {
  const graph = [...steps, complete];

  test("names exactly the four workspace-heavy steps, all in the generated graph", () => {
    expect([...RAM_WORKSPACE_STEP_KEYS].toSorted()).toEqual([
      "scout-site-archives",
      "sites",
      "tofu-validate",
      "verify",
    ]);
    const keys = new Set(steps.map((step) => step.key));
    for (const key of RAM_WORKSPACE_STEP_KEYS) expect(keys.has(key)).toBe(true);
  });

  test.each([undefined, false])(
    "leaves every pool as it was when the flag is %s",
    (ramWorkspace) => {
      const flag = ramWorkspace === undefined ? {} : { ramWorkspace };
      for (const event of ["pull_request", "push"]) {
        const base = { ...context, event };
        const routed = routeSteps(graph, { ...base, ...flag }, image);
        expect(pools(routed)).toEqual(pools(routeSteps(graph, base, image)));
        expect(routed.some((step) => onRamWorkspace(step))).toBe(false);
      }
    },
  );

  test.each([
    ["pull_request", "pr", "ci-ready"],
    ["push", "main", "ci-main"],
    ["manual", "main", "ci-main"],
  ])(
    "moves only the four steps of a %s to the %s pool's RAM agents",
    (event, lane, priority) => {
      const before = routeSteps(graph, { ...context, event }, image);
      const after = routeSteps(
        graph,
        { ...context, event, ramWorkspace: true },
        image,
      );
      expect(after.map((step) => step.key)).toEqual(
        before.map((step) => step.key),
      );
      for (const [index, step] of after.entries()) {
        const original = before[index];
        if (RAM_WORKSPACE_STEP_KEYS.has(step.key)) {
          expect(step.agentLabels, step.key).toEqual({
            "ci-pool": `${lane}-ram`,
            "kueue.x-k8s.io/priority-class": priority,
          });
          expect(onRamWorkspace(step), step.key).toBe(true);
          // Only the agent changes: resources, services and commands stay.
          expect({ ...step, agentLabels: undefined }).toEqual({
            ...original,
            agentLabels: undefined,
          });
        } else {
          expect(step, step.key).toEqual(original);
        }
      }
      expect(pools(after)["ci-complete"]).toBe("completion");
    },
  );

  test("keeps a feature-branch push in the PR pool's RAM agent, not main's", () => {
    const [routed] = routeSteps(
      [verify],
      { ...context, event: "push", branch: "feature", ramWorkspace: true },
      image,
    );
    expect(routed?.agentLabels?.["ci-pool"]).toBe("pr-ram");
  });

  test.each([{ maintenance: true }, { extended: true }])(
    "keeps background work %j on NVMe in its own pool",
    (background) => {
      for (const event of ["manual", "push"]) {
        expect(
          pools(
            routeSteps(
              graph,
              { ...context, event, ...background, ramWorkspace: true },
              image,
            ),
          ),
        ).toEqual(
          pools(routeSteps(graph, { ...context, event, ...background }, image)),
        );
      }
    },
  );

  test("puts the ENOSPC explanation first in every container of a RAM workflow, and nowhere else", () => {
    const routed = routeSteps(
      [
        verify,
        {
          ...verify,
          key: "sites",
          orderedSteps: [
            {
              key: "publish",
              image: verify.image,
              commands: ["true"],
              timeoutMinutes: 5,
              resources: verify.resources,
            },
          ],
        },
        ...steps.filter((step) => step.key === "pr-dryrun"),
      ],
      { ...context, ramWorkspace: true },
      image,
    );
    for (const step of routed) {
      for (const container of containers(step)) {
        expect(container.commands[0] === RAM_WORKSPACE_ENOSPC_TRAP).toBe(
          RAM_WORKSPACE_STEP_KEYS.has(step.key),
        );
        expect(
          container.commands.filter(
            (command) => command === RAM_WORKSPACE_ENOSPC_TRAP,
          ),
        ).toHaveLength(RAM_WORKSPACE_STEP_KEYS.has(step.key) ? 1 : 0);
      }
    }
    expect(routed.map((step) => containers(step).length)).toEqual([1, 2, 1]);
  });
});

const trainContext: RoutingContext = {
  ...context,
  branch: "merge-train/MT-42-a1",
};

describe("merge-train routing", () => {
  const trivy = steps.find((step) => step.key === "trivy");
  const semgrep = steps.find((step) => step.key === "semgrep");
  const dryrun = steps.find((step) => step.key === "pr-dryrun");
  const tofu = steps.find((step) => step.key === "tofu-validate");
  if (
    trivy === undefined ||
    semgrep === undefined ||
    dryrun === undefined ||
    tofu === undefined
  ) {
    throw new Error("missing merge-train routing fixtures");
  }
  const trainSteps = [verify, trivy, semgrep, dryrun, tofu, complete];

  test.each([true, false])(
    "only changes the agent pool for failure attribution (RAM enabled %s)",
    (ramWorkspace) => {
      const gates = trainGatesStep(TEST_IMAGES, "a".repeat(40));
      const [routed] = routeSteps(
        [gates],
        { ...trainContext, mergeTrain: true, ramWorkspace },
        image,
      );
      expect(routed).toEqual({
        ...gates,
        agentLabels: {
          ...gates.agentLabels,
          "ci-pool": "pr",
          "kueue.x-k8s.io/priority-class": "ci-main",
        },
      });
      expect(isPrLightWorkflow(gates)).toBe(false);
      const [onMain] = routeSteps(
        [gates],
        { ...context, event: "push", ramWorkspace },
        image,
      );
      expect(onMain?.agentLabels?.["ci-pool"]).toBe("main");
    },
  );

  test("keeps the train and its reserved completion at ci-main priority", () => {
    const routed = routeSteps(
      trainSteps,
      { ...trainContext, mergeTrain: true },
      image,
    );
    expect(pools(routed)).toEqual({
      verify: "main",
      trivy: "pr-light",
      semgrep: "pr-light",
      "pr-dryrun": "main",
      "tofu-validate": "main",
      "ci-complete": "completion",
    });
    for (const step of routed) {
      expect(
        step.agentLabels?.["kueue.x-k8s.io/priority-class"],
        step.key,
      ).toBe("ci-main");
    }
  });

  test("shares PR RAM slots only for train verify and keeps ci-main priority", () => {
    const routed = routeSteps(
      trainSteps,
      { ...trainContext, mergeTrain: true, ramWorkspace: true },
      image,
    );
    expect(pools(routed)).toEqual({
      verify: "pr-ram",
      trivy: "pr-light",
      semgrep: "pr-light",
      "pr-dryrun": "main",
      "tofu-validate": "main-ram",
      "ci-complete": "completion",
    });
    const [original] = routeSteps(
      [verify],
      { ...trainContext, mergeTrain: true },
      image,
    );
    expect(routed[0]).toEqual({
      ...original,
      agentLabels: { ...original?.agentLabels, "ci-pool": "pr-ram" },
    });
    for (const step of routed) {
      expect(
        step.agentLabels?.["kueue.x-k8s.io/priority-class"],
        step.key,
      ).toBe("ci-main");
    }
  });

  test.each([true, false])(
    "only changes the worker pool for train scans and Scout app and public audits (RAM %s)",
    (ramWorkspace) => {
      const checks = [
        trivy,
        semgrep,
        ...steps.filter((step) => step.key.startsWith("scout-design-audit-")),
      ];
      const main = routeSteps(
        checks,
        { ...context, event: "push", ramWorkspace },
        image,
      );
      const train = routeSteps(
        checks,
        { ...trainContext, mergeTrain: true, ramWorkspace },
        image,
      );
      expect(new Set(Object.values(pools(main)))).toEqual(new Set(["main"]));
      const expected: Record<string, string> = {
        trivy: "pr-light",
        semgrep: "pr-light",
        "scout-design-audit-app-1": "pr",
        "scout-design-audit-app-2": "pr",
        "scout-design-audit-public": "pr",
        "scout-design-audit-docs": "main",
      };
      expect(pools(train)).toEqual(expected);
      expect(train).toEqual(
        main.map((step) => ({
          ...step,
          agentLabels: { ...step.agentLabels, "ci-pool": expected[step.key] },
        })),
      );
    },
  );

  test("a heavier scanner cannot consume the light reserve on a train", () => {
    const routed = routeSteps(
      [{ ...trivy, resources: MEDIUM_TIER }],
      { ...trainContext, mergeTrain: true },
      image,
    );
    expect(pools(routed)).toEqual({ trivy: "main" });
  });

  test("keeps mergeTrain: false in PR pools at ci-ready", () => {
    const plain = routeSteps(
      trainSteps,
      { ...trainContext, mergeTrain: false },
      image,
    );
    expect(pools(plain)).toEqual({
      verify: "pr",
      trivy: "pr-light",
      semgrep: "pr-light",
      "pr-dryrun": "pr",
      "tofu-validate": "pr",
      "ci-complete": "completion",
    });
    for (const step of plain) {
      expect(
        step.agentLabels?.["kueue.x-k8s.io/priority-class"],
        step.key,
      ).toBe("ci-ready");
    }

    const withRam = routeSteps(
      trainSteps,
      { ...trainContext, mergeTrain: false, ramWorkspace: true },
      image,
    );
    expect(pools(withRam)).toEqual({
      verify: "pr-ram",
      trivy: "pr-light",
      semgrep: "pr-light",
      "pr-dryrun": "pr",
      "tofu-validate": "pr-ram",
      "ci-complete": "completion",
    });
    for (const step of withRam) {
      expect(
        step.agentLabels?.["kueue.x-k8s.io/priority-class"],
        step.key,
      ).toBe("ci-ready");
    }
  });

  test.each([
    { background: { canary: true }, pool: "pr", priority: "ci-draft" },
    { background: { extended: true }, pool: "pr", priority: "ci-draft" },
    {
      background: { maintenance: true },
      pool: "maintenance",
      priority: "ci-main",
    },
  ])(
    "does not let background work ($background) take main even if mergeTrain is set",
    ({ background, pool, priority }) => {
      const [routed] = routeSteps(
        [verify],
        { ...trainContext, mergeTrain: true, ...background },
        image,
      );
      expect(routed?.agentLabels).toEqual({
        "ci-pool": pool,
        "kueue.x-k8s.io/priority-class": priority,
      });
    },
  );
});
