import { describe, expect, test } from "vitest";
import {
  WorkerRecoveryContextSchema,
  type WorkerRecoveryContext,
} from "@shepherdjerred/delivery/contract";
import rawApplication from "./fixtures/scout-beta-01372cf9-application.json" with { type: "json" };
import rawContext from "./fixtures/scout-beta-01372cf9-context.json" with { type: "json" };
import rawHosts from "./fixtures/scout-beta-01372cf9-hosts.json" with { type: "json" };
import { deliveryOperationId } from "#lib/delivery/selection.ts";
import { modelWorkerRecovery } from "#lib/delivery/workers/worker-recovery-model.ts";
import { requireUnsubmittedSync } from "#lib/delivery/workers/worker-recovery-unsubmitted.ts";
import {
  proveSettledWorkerRecovery,
  type WorkerRecoveryEffects,
} from "#lib/delivery/workers/worker-recovery.ts";

/**
 * scout-for-lol/beta 01372cf9 (AI-1480, INC-68): step-apply-safety wrote the
 * worker body (workerPool generation 461, candidate ed08b64d1f) and step-sync
 * was recorded, then sync-managed's own pre-sync apply-safety read hit
 * ECONNRESET during the torvalds reboot, before any Argo operation. The
 * Application's last operation is still the previous accepted release's
 * 05:24Z sync (request 07b7179b). Captured read-only on 2026-12-10 from
 * `toolkit deploy workers recovery`, the live `scout-beta` Application, and
 * the `scout-beta` worker Pods and Deployments (unread lists trimmed: retired
 * hosts, managed fields, older history, per-resource sync results, env).
 * The reboot also left a Succeeded retained Pod beside its replacement.
 */
const CANDIDATE = "ed08b64d1f23ead5d29e98ef732e61f422243f82";
const PREVIOUS_REQUEST = "07b7179b-95b9-4a61-8c08-7fdb32aa5eee";
const PRIOR_OPERATION = "044b674f-5189-4ebc-b782-a98834bd6906";

type Application = typeof rawApplication;
type Hosts = typeof rawHosts;

function context(): WorkerRecoveryContext {
  return WorkerRecoveryContextSchema.parse(structuredClone(rawContext));
}

function application(edit?: (app: Application) => void): Application {
  const app = structuredClone(rawApplication);
  edit?.(app);
  return app;
}

function setInfo(app: Application, name: string, value: string) {
  const entry = app.status.operationState.operation.info.find(
    (item) => item.name === name,
  );
  if (entry === undefined) throw new Error(`Fixture lacks ${name}`);
  entry.value = value;
}

function effects(
  app: unknown,
  edit?: (hosts: Hosts) => void,
): WorkerRecoveryEffects {
  const hosts = structuredClone(rawHosts);
  edit?.(hosts);
  return {
    workflowClosed: () =>
      Promise.resolve(
        "delivery/01372cf9-6e94-4085-a449-e3243a33d22f/closed-run",
      ),
    readApplication: () => Promise.resolve(app),
    terminalJobs: () => Promise.resolve([]),
    resources: (_application, kind) =>
      Promise.resolve(kind === "Deployment" ? hosts.deployments : hosts.pods),
    pollers: () => Promise.resolve(),
    routes: (pool) =>
      Promise.resolve(
        (pool.versions[0]?.host.routes ?? []).map((route) => ({
          ...route,
          currentBuildId: hosts.routing.beta,
          rampingBuildId: null,
          routingConflictToken: `${route.namespace}-token`,
        })),
      ),
    noCandidateReferences: (pool) =>
      hosts.routing.beta === pool.candidateBuildId
        ? Promise.reject(
            new Error(
              "Unapplied candidate has routing or open execution references",
            ),
          )
        : Promise.resolve(),
  };
}

async function prove(app: unknown, edit?: (hosts: Hosts) => void) {
  const input = context();
  return await proveSettledWorkerRecovery(input, effects(app, edit));
}

describe("worker sync recorded but never submitted to Argo (scout-beta 01372cf9)", () => {
  test("the fixture is the failed-sync shape whose last operation is the previous accepted release", () => {
    const detail = context().deployment;
    const model = modelWorkerRecovery(detail);
    expect(model).toMatchObject({ failedSync: true, wroteBody: true });
    expect(
      deliveryOperationId(detail.deployment.previousAcceptedDeploymentId ?? ""),
    ).toBe(PREVIOUS_REQUEST);
    expect(model?.requestId).toBe("f0cbaef3-cc63-4ef7-8a8c-61d107f157aa");
    // The reboot's terminal Pod sits beside the routed host's replacement.
    expect(
      rawHosts.pods
        .filter((pod) => pod.metadata.name.includes("0b284ab5934f"))
        .map((pod) => pod.status.phase)
        .toSorted(),
    ).toEqual(["Running", "Succeeded"]);
  });

  test("settles as the written, never-synced body with readback evidence", async () => {
    const proof = await prove(application());
    const summary = proof.evidence.find(
      (entry) => entry.kind === "reconciliation",
    )?.summary;
    expect(summary).toContain("unsynced candidate body stays");
    expect(summary).toContain(
      `the last operation ${PRIOR_OPERATION} is the previous accepted release's request ${PREVIOUS_REQUEST}`,
    );
    expect(summary).toContain("synced history 1060");
    expect(proof.routes.map((route) => route.currentBuildId)).toEqual([
      "0b284ab5934f05dd1a0de00541796f9bc4963739",
    ]);
  });

  test("settles when an automated Argo self-heal sync ran before this deployment started", async () => {
    const proof = await prove(
      application((app) => {
        Object.assign(app.status.operationState.operation, {
          info: undefined,
          initiatedBy: { automated: true },
        });
      }),
    );
    const summary = proof.evidence.find(
      (entry) => entry.kind === "reconciliation",
    )?.summary;
    expect(summary).toContain("unsynced candidate body stays");
    expect(summary).toContain(
      "the last operation is an automated Argo self-heal sync",
    );
    expect(summary).toContain("synced history 1060");
  });

  const refusals: [string, RegExp, (app: Application) => void][] = [
    [
      "a manual sync with no request metadata",
      /has no unique ci\.sjer\.red\/request-id/u,
      (app) => {
        Object.assign(app.status.operationState.operation, {
          info: undefined,
          initiatedBy: { username: "admin" },
        });
      },
    ],
    [
      "an automated flag paired with a username and no request metadata",
      /has no unique ci\.sjer\.red\/request-id/u,
      (app) => {
        Object.assign(app.status.operationState.operation, {
          info: undefined,
          initiatedBy: { automated: true, username: "admin" },
        });
      },
    ],
    [
      "an automated self-heal sync that finished after this deployment started",
      /ran after this deployment started/u,
      (app) => {
        Object.assign(app.status.operationState.operation, {
          info: undefined,
          initiatedBy: { automated: true },
        });
        app.status.operationState.finishedAt = "2026-12-10T08:50:00Z";
      },
    ],
    [
      "another release's operation",
      /not the previous accepted release's sync/u,
      (app) => {
        setInfo(app, "ci.sjer.red/request-id", "another-request");
      },
    ],
    [
      "an operation that finished after this deployment started",
      /ran after this deployment started/u,
      (app) => {
        app.status.operationState.finishedAt = "2026-12-10T08:50:00Z";
      },
    ],
    [
      "explicitly enabled automated sync",
      /automated sync is enabled/u,
      (app) => {
        app.spec.syncPolicy.automated.enabled = true;
      },
    ],
    [
      "implicitly enabled automated sync",
      /automated sync is enabled/u,
      (app) => {
        Object.assign(app.spec.syncPolicy, { automated: {} });
      },
    ],
    [
      "an operation in flight",
      /not a quiescent single-source Application/u,
      (app) => {
        Object.assign(app, { operation: { sync: {} } });
      },
    ],
    [
      "a last sync result that is not the latest history",
      /last sync result is not its latest history source/u,
      (app) => {
        app.status.operationState.syncResult.source.targetRevision = "0.0.0";
      },
    ],
    [
      "a prior Application that differs from the recorded prior source",
      /not its recorded prior source/u,
      (app) => {
        app.spec.destination.namespace = "elsewhere";
      },
    ],
    [
      "a written body that is not this deployment's render",
      /prior source or ownership changed/u,
      (app) => {
        const [image] = app.spec.source.helm.parameters;
        if (image === undefined) throw new Error("Fixture lacks parameters");
        image.value = `${image.value}0`;
      },
    ],
    [
      "the prior body with the sync step recorded",
      /does not hold this deployment's written body/u,
      (app) => {
        const latest = app.status.history.at(-1);
        if (latest === undefined) throw new Error("Fixture lacks history");
        app.spec.source = structuredClone(latest.source);
      },
    ],
    [
      "another environment's Application",
      /not owned by this environment/u,
      (app) => {
        app.metadata.annotations["delivery.shepherdjerred.com/environment"] =
          "scout-for-lol/prod";
      },
    ],
  ];

  test.each(refusals)("refuses %s", async (_name, message, edit) => {
    await expect(prove(application(edit))).rejects.toThrow(message);
  });

  test("this deployment's own request on the Application is never an unsubmitted sync", () => {
    const detail = context().deployment;
    const model = modelWorkerRecovery(detail);
    if (model === null) throw new Error("Fixture is a model recipe");
    const owned = application((app) => {
      setInfo(app, "ci.sjer.red/request-id", model.requestId);
    });
    expect(() => requireUnsubmittedSync(owned, detail, model)).toThrow(
      /sync request reached the worker Application/u,
    );
  });

  test("a sync step with a running apply-safety is never an unsubmitted sync", () => {
    const detail = context().deployment;
    const stages = detail.stages.map((stage) =>
      stage.key === "step-apply-safety"
        ? { ...stage, status: "running" as const }
        : stage,
    );
    const model = modelWorkerRecovery({ ...detail, stages });
    if (model === null) throw new Error("Fixture is a model recipe");
    expect(() =>
      requireUnsubmittedSync(application(), { ...detail, stages }, model),
    ).toThrow(/requires a succeeded apply-safety/u);
  });
});

describe("hosts of the unsubmitted sync (scout-beta 01372cf9)", () => {
  test("refuses when the candidate owns routing or runs a Pod, or no live host remains", async () => {
    await expect(
      prove(application(), (hosts) => {
        hosts.routing.beta = CANDIDATE;
      }),
    ).rejects.toThrow(/routing or open execution references/u);
    await expect(
      prove(application(), (hosts) => {
        const running = hosts.pods.find(
          (pod) => pod.status.phase === "Running",
        );
        if (running === undefined) throw new Error("Fixture lacks a host");
        hosts.pods.push({
          ...structuredClone(running),
          spec: {
            containers: [
              {
                name: running.spec.containers[0]?.name ?? "host",
                image: `docker.io/shepherdjerred/scout-for-lol@sha256:41b138ea7d72a1f34f03aaf6c8f47653245cefc8b780799a3ca90e42473abe49`,
              },
            ],
          },
        });
      }),
    ).rejects.toThrow(
      /Unapplied candidate unexpectedly has a live worker Pod/u,
    );
    // Only the reboot's terminal Pod is left for the routed host: no live host.
    await expect(
      prove(application(), (hosts) => {
        hosts.pods = hosts.pods.filter(
          (pod) =>
            !(
              pod.metadata.name.includes("0b284ab5934f") &&
              pod.status.phase === "Running"
            ),
        );
      }),
    ).rejects.toThrow(/has no live host/u);
  });

  // Only a Succeeded or Failed Pod with no running container is skipped.
  const unfinished: [string, (pod: Hosts["pods"][number]) => void][] = [
    [
      "a Pending Pod",
      (pod) => {
        pod.status.phase = "Pending";
      },
    ],
    [
      "an Unknown Pod",
      (pod) => {
        pod.status.phase = "Unknown";
      },
    ],
    [
      "a Succeeded Pod whose container still runs",
      (pod) => {
        for (const status of pod.status.containerStatuses)
          Object.assign(status.state, { running: {} });
      },
    ],
    [
      "a terminating Pod that still runs",
      (pod) => {
        pod.status.phase = "Running";
        Object.assign(pod.metadata, {
          deletionTimestamp: "2026-12-10T08:41:25Z",
        });
      },
    ],
  ];

  test.each(unfinished)(
    "still counts %s beside the routed host as a host that must prove its image",
    async (_name, edit) => {
      await expect(
        prove(application(), (hosts) => {
          const reboot = hosts.pods.find(
            (pod) =>
              pod.metadata.name.includes("0b284ab5934f") &&
              pod.status.phase === "Succeeded",
          );
          if (reboot === undefined)
            throw new Error("Fixture lacks the reboot's terminal Pod");
          edit(reboot);
        }),
      ).rejects.toThrow(/does not prove its exact original runtime image/u);
    },
  );
});
