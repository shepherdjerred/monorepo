import { describe, expect, test } from "vitest";
import type { AlertmanagerAlert } from "@shepherdjerred/ops-clients/alertmanager.ts";
import type {
  ArgoApplication,
  PodStatus,
} from "@shepherdjerred/ops-clients/kubernetes.ts";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import { SignalSchema } from "@shepherdjerred/ops-model/snapshot.ts";
import { alertSeverity, mapAlerts } from "./alerts.ts";
import {
  argoAppState,
  mapArgoApplications,
  updateOutOfSyncSince,
} from "./argocd.ts";
import { mapKubernetes, podSeverity } from "./kubernetes.ts";
import {
  mapTalos,
  parseMachineStatuses,
  parseServices,
  splitJsonDocuments,
} from "./talos.ts";

const now = new Date("2026-09-24T12:00:00.000Z");
const context = { now, services: new ServiceIndex() };

function minutesAgo(minutes: number): string {
  return new Date(now.getTime() - minutes * 60_000).toISOString();
}

function alert(
  labels: Record<string, string>,
  startedMinutesAgo: number,
): AlertmanagerAlert {
  return {
    fingerprint: `fp-${labels["alertname"] ?? "x"}`,
    labels,
    annotations: { summary: `${labels["alertname"] ?? "x"} summary` },
    startsAt: minutesAgo(startedMinutesAgo),
    status: { state: "active", silencedBy: [], inhibitedBy: [] },
  };
}

describe("alerts", () => {
  test("groups only canonical workload identity and drops suppressed alerts", () => {
    const base = {
      alertname: "WorkflowFailed",
      namespace: "temporal",
      severity: "warning",
    };
    const first = alert(
      {
        ...base,
        exported_namespace: "prod",
        workflowType: "runBackup",
        task_queue: "infra",
        workflow_id: "a",
      },
      60,
    );
    const second = {
      ...alert(
        {
          ...base,
          temporalNamespace: "prod",
          workflowType: "runBackup",
          taskQueue: "infra",
          workflow_id: "b",
        },
        60,
      ),
      annotations: {
        summary: "another execution",
        description: "different failure",
      },
    };
    const beta = alert(
      {
        ...base,
        temporal_namespace: "beta",
        workflow_type: "runBackup",
        taskqueue: "infra",
      },
      60,
    );
    const vacuum = alert(
      {
        ...base,
        temporal_namespace: "prod",
        workflow_type: "runVacuum",
        taskqueue: "home",
      },
      60,
    );
    const suppressed = {
      ...first,
      status: {
        ...first.status,
        state: "suppressed" as const,
        silencedBy: ["s1"],
      },
    };
    const result = mapAlerts(
      [first, second, beta, vacuum, suppressed],
      [],
      context,
    );
    expect(result.signals).toHaveLength(3);
    expect(result.signals[0]).toMatchObject({
      title: "WorkflowFailed: runBackup (×2)",
      attributes: { count: 2, temporalNamespace: "prod", taskQueue: "infra" },
    });
    expect(result.metrics[0]?.value).toBe(4);
    expect(new Set(result.signals.map((signal) => signal.id)).size).toBe(3);
  });
  test.each([
    ["critical", "error"],
    ["warning", "warning"],
    ["info", "info"],
    ["page-me", "warning"],
  ])("severity label %s maps to %s", (label, expected) => {
    expect(alertSeverity(alert({ severity: label }, 1))).toBe(expected);
  });

  test("needsMe after 30 minutes, drops control/info/null-receiver alerts, maps the service", () => {
    const result = mapAlerts(
      [
        alert({ alertname: "Watchdog", severity: "none" }, 600),
        alert({ alertname: "InfoInhibitor", severity: "none" }, 600),
        alert({ alertname: "NoisyInfo", severity: "info" }, 60),
        {
          ...alert({ alertname: "NullRouted", severity: "warning" }, 60),
          receivers: [{ name: "null" }],
        },
        {
          ...alert(
            {
              alertname: "TrackerDown",
              severity: "critical",
              namespace: "tracker",
            },
            45,
          ),
          receivers: [{ name: "null" }, { name: "alerts" }],
        },
        alert({ alertname: "DiskFilling", severity: "warning" }, 5),
      ],
      [],
      context,
    );
    expect(
      result.signals.map((s) => [s.id, s.severity, s.needsMe, s.service]),
    ).toEqual([
      ["alerts:TrackerDown:tracker", "error", true, "tracker"],
      ["alerts:DiskFilling:-", "warning", false, undefined],
    ]);
    expect(result.metrics.map((m) => [m.id, m.value, m.severity])).toEqual([
      ["alerts.firing", 2, "error"],
      ["alerts.critical", 1, "error"],
      ["alerts.warning", 1, "warning"],
      ["house.chores.open", 0, "ok"],
    ]);
    expect(result.changes).toEqual([]);
    for (const signal of result.signals) {
      expect(() => SignalSchema.parse(signal)).not.toThrow();
    }
  });
});

describe("alerts household split and grouping", () => {
  test("splits household chores out of Ops signals and counts them at ok severity", () => {
    const result = mapAlerts(
      [
        alert(
          {
            alertname: "RoborockConsumableDue",
            category: "household",
            severity: "warning",
            service: "roborock",
          },
          120,
        ),
        alert(
          {
            alertname: "LitterRobotWasteDrawerNearlyFull",
            category: "household",
            severity: "critical",
            service: "pet-care",
          },
          90,
        ),
        {
          ...alert(
            {
              alertname: "SilencedChore",
              category: "household",
              severity: "warning",
            },
            30,
          ),
          status: { state: "suppressed", silencedBy: ["s1"], inhibitedBy: [] },
        },
      ],
      [],
      context,
    );
    expect(result.signals).toEqual([]);
    expect(result.metrics.map((m) => [m.id, m.value, m.severity])).toEqual([
      ["alerts.firing", 0, "ok"],
      ["alerts.critical", 0, "ok"],
      ["alerts.warning", 0, "ok"],
      ["house.chores.open", 2, "ok"],
    ]);
  });

  test("groups repeated alerts by name and namespace", () => {
    const result = mapAlerts(
      [
        alert(
          {
            alertname: "WorkflowFailed",
            severity: "warning",
            namespace: "temporal",
          },
          10,
        ),
        alert(
          {
            alertname: "WorkflowFailed",
            severity: "critical",
            namespace: "temporal",
          },
          90,
        ),
        alert(
          {
            alertname: "WorkflowFailed",
            severity: "warning",
            namespace: "temporal",
          },
          5,
        ),
        alert(
          {
            alertname: "WorkflowFailed",
            severity: "warning",
            namespace: "tracker",
          },
          5,
        ),
      ],
      [],
      context,
    );
    expect(
      result.signals.map((s) => [
        s.id,
        s.severity,
        s.needsMe,
        s.attributes?.["count"],
        s.title,
      ]),
    ).toEqual([
      [
        "alerts:WorkflowFailed:temporal",
        "error",
        true,
        3,
        "WorkflowFailed summary (×3)",
      ],
      [
        "alerts:WorkflowFailed:tracker",
        "warning",
        false,
        1,
        "WorkflowFailed summary",
      ],
    ]);
    expect(result.signals[0]?.since).toBe(minutesAgo(90));
    const firing = result.metrics.find((m) => m.id === "alerts.firing");
    expect([firing?.value, firing?.severity]).toEqual([4, "error"]);
  });

  test("preserves PVC, schedule, and stream identity so per-entity dedup can match alerts", () => {
    const result = mapAlerts(
      [
        alert(
          {
            alertname: "PVCProjectedFullWithin60Days",
            severity: "warning",
            namespace: "media",
            persistentvolumeclaim: "pvc-a",
          },
          60,
        ),
        alert(
          {
            alertname: "PVCProjectedFullWithin60Days",
            severity: "warning",
            namespace: "media",
            persistentvolumeclaim: "pvc-b",
          },
          60,
        ),
        alert(
          {
            alertname: "TemporalScheduledCurrentFailure",
            severity: "warning",
            temporal_namespace: "prod",
            schedule_id: "nightly-a",
          },
          60,
        ),
        alert(
          {
            alertname: "CiMaintenanceStreamBlocked",
            severity: "warning",
            temporalNamespace: "prod",
            stream: "ci-images",
          },
          60,
        ),
      ],
      [],
      context,
    );
    expect(result.signals.map((s) => [s.id, s.attributes])).toEqual([
      [
        "alerts:PVCProjectedFullWithin60Days:media:pvc-a",
        expect.objectContaining({ persistentvolumeclaim: "pvc-a" }),
      ],
      [
        "alerts:PVCProjectedFullWithin60Days:media:pvc-b",
        expect.objectContaining({ persistentvolumeclaim: "pvc-b" }),
      ],
      [
        "alerts:TemporalScheduledCurrentFailure:-:prod:-:-:nightly-a",
        expect.objectContaining({
          temporalNamespace: "prod",
          schedule: "nightly-a",
        }),
      ],
      [
        "alerts:CiMaintenanceStreamBlocked:-:prod:-:-:ci-images",
        expect.objectContaining({
          temporalNamespace: "prod",
          stream: "ci-images",
        }),
      ],
    ]);
  });
});

describe("alerts.firing severity", () => {
  test.each([
    {
      name: "a critical alert",
      labels: ["warning", "critical"],
      wantCount: 2,
      want: "error",
    },
    {
      name: "an error alert alongside dropped info",
      labels: ["info", "error"],
      wantCount: 1,
      want: "error",
    },
    {
      name: "only warnings alongside dropped info",
      labels: ["warning", "info"],
      wantCount: 1,
      want: "warning",
    },
    {
      name: "an unrecognised label",
      labels: ["page-me"],
      wantCount: 1,
      want: "warning",
    },
    {
      name: "only info",
      labels: ["info"],
      wantCount: 0,
      want: "ok",
    },
    { name: "nothing firing", labels: [], wantCount: 0, want: "ok" },
  ])(
    "the firing count is as severe as $name: $want",
    ({ labels, wantCount, want }) => {
      const result = mapAlerts(
        [
          // Fires by design, so it never colours the count.
          alert({ alertname: "Watchdog", severity: "critical" }, 600),
          alert({ alertname: "InfoInhibitor", severity: "critical" }, 600),
          ...labels.map((severity, index) =>
            alert({ alertname: `Alert${String(index)}`, severity }, 5),
          ),
        ],
        [],
        context,
      );
      const firing = result.metrics.find((m) => m.id === "alerts.firing");
      expect([firing?.value, firing?.severity]).toEqual([wantCount, want]);
    },
  );

  test("an alert without a severity label makes the firing count a warning", () => {
    const result = mapAlerts(
      [alert({ alertname: "Unlabelled" }, 5)],
      [],
      context,
    );
    expect(result.metrics.find((m) => m.id === "alerts.firing")?.severity).toBe(
      "warning",
    );
  });
});

function pod(overrides: Partial<PodStatus>): PodStatus {
  return {
    namespace: "tracker",
    name: "tracker-abc",
    phase: "Running",
    createdAt: minutesAgo(60),
    ownerKind: "ReplicaSet",
    restarts: 0,
    problem: undefined,
    stuck: false,
    ...overrides,
  };
}

describe("kubernetes", () => {
  test("pod severity policy", () => {
    expect(podSeverity(pod({}), now)).toBeUndefined();
    expect(
      podSeverity(pod({ problem: "app: CrashLoopBackOff", stuck: true }), now),
    ).toBe("error");
    expect(
      podSeverity(
        pod({ phase: "Pending", problem: "Pending", createdAt: minutesAgo(2) }),
        now,
      ),
    ).toBeUndefined();
    expect(
      podSeverity(
        pod({
          phase: "Pending",
          problem: "Pending",
          createdAt: minutesAgo(30),
        }),
        now,
      ),
    ).toBe("warning");
    expect(podSeverity(pod({ phase: "Failed", problem: "Evicted" }), now)).toBe(
      "info",
    );
  });

  test("a NotReady node is an error and counted", () => {
    const result = mapKubernetes(
      [
        {
          name: "torvalds",
          ready: true,
          readySince: undefined,
          osImage: "Talos",
          kubeletVersion: "v1",
        },
        {
          name: "liskov",
          ready: false,
          readySince: minutesAgo(10),
          osImage: "Talos",
          kubeletVersion: "v1",
        },
      ],
      [pod({ problem: "app: ImagePullBackOff", stuck: true })],
      context,
    );
    expect(result.signals.map((s) => [s.id, s.severity])).toEqual([
      ["kubernetes:node:liskov", "error"],
      ["kubernetes:pod:tracker/tracker-abc", "error"],
    ]);
    expect(result.metrics.find((m) => m.id === "nodes.ready")).toMatchObject({
      value: 1,
      severity: "error",
    });
    expect(result.metrics.find((m) => m.id === "pods.unhealthy")?.value).toBe(
      1,
    );
  });
});

function app(overrides: Partial<ArgoApplication>): ArgoApplication {
  return {
    name: "tracker",
    project: "default",
    destinationNamespace: "tracker",
    sync: "Synced",
    health: "Healthy",
    revision: "0123456789abcdef0123456789abcdef01234567",
    history: [],
    operation: undefined,
    ...overrides,
  };
}

describe("argocd", () => {
  test("verified root termination preserves current health and sync severity", () => {
    const verified = app({
      name: "apps",
      verifiedReleaseTermination: true,
      operation: {
        phase: "Failed",
        message: "Operation terminated",
        startedAt: minutesAgo(3),
        finishedAt: minutesAgo(2),
      },
    });
    expect(argoAppState(verified, undefined, now)).toEqual({
      severity: "ok",
      needsMe: false,
      reasons: [],
    });
    expect(
      argoAppState({ ...verified, health: "Degraded" }, undefined, now)
        .severity,
    ).toBe("error");
    expect(
      argoAppState(
        { ...verified, sync: "OutOfSync" },
        new Date(minutesAgo(20)),
        now,
      ).severity,
    ).toBe("warning");
    const result = mapArgoApplications([verified], new Map(), context);
    expect(result.signals).toEqual([]);
    expect(result.changes[0]).toMatchObject({
      kind: "sync",
      severity: "info",
      title: "apps release verified after owned prune termination",
    });
  });

  test("OutOfSync is info within the grace period and a warning after it", () => {
    const outOfSync = app({ sync: "OutOfSync" });
    expect(argoAppState(outOfSync, new Date(minutesAgo(5)), now).severity).toBe(
      "info",
    );
    expect(
      argoAppState(outOfSync, new Date(minutesAgo(20)), now).severity,
    ).toBe("warning");
    const syncing = app({
      sync: "OutOfSync",
      operation: {
        phase: "Running",
        message: undefined,
        startedAt: minutesAgo(1),
        finishedAt: undefined,
      },
    });
    expect(argoAppState(syncing, new Date(minutesAgo(20)), now).severity).toBe(
      "info",
    );
  });

  test("Degraded is an error and a failed sync needs me", () => {
    expect(
      argoAppState(app({ health: "Degraded" }), undefined, now),
    ).toMatchObject({
      severity: "error",
      needsMe: false,
    });
    const failed = argoAppState(
      app({
        operation: {
          phase: "Failed",
          message: "hook failed",
          startedAt: minutesAgo(3),
          finishedAt: minutesAgo(2),
        },
      }),
      undefined,
      now,
    );
    expect(failed).toMatchObject({ severity: "error", needsMe: true });
  });

  test("tracks OutOfSync onset and emits recent deploys as changes", () => {
    const tracker = new Map<string, Date>();
    updateOutOfSyncSince(
      tracker,
      [app({ sync: "OutOfSync" })],
      new Date(minutesAgo(20)),
    );
    updateOutOfSyncSince(tracker, [app({ sync: "OutOfSync" })], now);
    expect(tracker.get("tracker")?.toISOString()).toBe(minutesAgo(20));
    const result = mapArgoApplications(
      [
        app({
          sync: "OutOfSync",
          history: [
            {
              id: 1,
              revision: "aaaaaaa",
              deployedAt: minutesAgo(60 * 48),
              deployStartedAt: undefined,
            },
            {
              id: 2,
              revision: "bbbbbbb",
              deployedAt: minutesAgo(30),
              deployStartedAt: undefined,
            },
          ],
        }),
        app({ name: "unknown-app", destinationNamespace: undefined }),
      ],
      tracker,
      context,
    );
    expect(result.signals).toHaveLength(1);
    expect(result.signals[0]).toMatchObject({
      id: "argocd:app:tracker",
      severity: "warning",
      service: "tracker",
      since: minutesAgo(20),
    });
    expect(result.changes.map((c) => c.externalId)).toEqual([
      "tracker:deploy:2",
    ]);
    expect(result.signals[0]?.links?.[0]?.url).toBe(
      "https://argocd.tailnet-1a49.ts.net/applications/argocd/tracker",
    );
    updateOutOfSyncSince(tracker, [app({})], now);
    expect(tracker.size).toBe(0);
  });
});

describe("talos", () => {
  const machineStatus = `{
    "node": "192.168.1.81",
    "metadata": {"namespace": "runtime", "id": "machine"},
    "spec": {"stage": "running", "status": {"ready": false, "unmetConditions": [{"name": "nodeReady", "reason": "node not ready"}]}}
}
{
    "node": "192.168.1.82",
    "metadata": {"namespace": "runtime", "id": "machine"},
    "spec": {"stage": "running", "status": {"ready": true, "unmetConditions": null}}
}`;
  const services = `{"node": "192.168.1.81", "metadata": {"id": "etcd"}, "spec": {"running": true, "healthy": false, "unknown": false}}
{"node": "192.168.1.81", "metadata": {"id": "udevd"}, "spec": {"running": true, "healthy": false, "unknown": true}}
{"node": "192.168.1.81", "metadata": {"id": "kubelet"}, "spec": {"running": false, "healthy": false, "unknown": false}}`;

  test("splits concatenated documents, including braces inside strings", () => {
    expect(splitJsonDocuments('{"a": "}{"}\n{"b": {"c": 1}}')).toEqual([
      { a: "}{" },
      { b: { c: 1 } },
    ]);
    expect(() => splitJsonDocuments('{"a": 1')).toThrow(/ended inside/);
  });

  test("maps not-ready machines and failing services", () => {
    const result = mapTalos(
      parseMachineStatuses(machineStatus),
      parseServices(services),
    );
    expect(result.signals.map((s) => [s.id, s.severity])).toEqual([
      ["talos:machine:192.168.1.81", "error"],
      ["talos:service:192.168.1.81:etcd", "warning"],
      ["talos:service:192.168.1.81:kubelet", "error"],
    ]);
    expect(result.signals[0]?.detail).toBe("nodeReady: node not ready");
  });

  test("no machine status is a failed source", () => {
    expect(() => mapTalos([], [])).toThrow(/no machine status/);
  });
});
