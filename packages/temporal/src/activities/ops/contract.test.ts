import { describe, expect, test } from "vitest";
import { summarizeTracker } from "@shepherdjerred/ops-clients/tracker.ts";
import type { PrometheusSample } from "@shepherdjerred/ops-clients/prometheus.ts";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import {
  OpsIngestSchema,
  SnapshotSchema,
  SOURCE_IDS,
  type SourceId,
} from "@shepherdjerred/ops-model/snapshot.ts";
import { mapAi } from "./ai.ts";
import { mapAlerts } from "./alerts.ts";
import { mapArgoApplications } from "./argocd.ts";
import { mapBugsink } from "./bugsink.ts";
import { mapCi } from "./ci.ts";
import { collectExperiments } from "./experiments/collector.ts";
import { mapGitHub } from "./github.ts";
import { mapKubernetes } from "./kubernetes.ts";
import { mapTracker } from "./tracker.ts";
import { mapLogs } from "./logs.ts";
import { mapTraces } from "./traces.ts";
import { mapMaintenance } from "./maintenance.ts";
import { mapTemporalSchedules } from "./temporal-schedules.ts";
import { buildOpsIngest, type OpsCollectorOutcome } from "./ops-publish.ts";
import type { OpsCollection } from "./ops-types.ts";
import { mapAnalytics, mapProbes } from "./product.ts";
import { mapRenovate } from "./renovate.ts";
import { mapTalos } from "./talos.ts";

const now = new Date("2026-09-24T12:00:00.000Z");
const context = { now, services: new ServiceIndex() };
const ago = (hours: number) =>
  new Date(now.getTime() - hours * 3_600_000).toISOString();
const sample = (
  value: number,
  metric: Record<string, string> = {},
): PrometheusSample => ({ metric, value });
const PR_URL = "https://github.com/shepherdjerred/monorepo/pull/7";
const SHA = "0123456789abcdef0123456789abcdef01234567";

const openPr = {
  number: 7,
  title: "feat(birmel): thing",
  url: PR_URL,
  author: { login: "derrej", kind: "user" as const },
  draft: false,
  createdAt: ago(200),
  updatedAt: ago(190),
  reviewDecision: null,
  mergeable: "CONFLICTING" as const,
  branch: "feature",
  baseRefName: "main",
  headOid: SHA,
  exactHeadApproved: false,
  labels: [],
  checks: "FAILURE" as const,
};

/** One problem-bearing fixture per source, run through its real mapper. */
const COLLECTIONS: Record<SourceId, OpsCollection> = {
  experiments: await collectExperiments("http://experiments:7408", () =>
    Promise.resolve(Response.json({ dueCount: 2 })),
  ),
  alerts: mapAlerts(
    [
      {
        fingerprint: "f1",
        labels: {
          alertname: "BirmelDown",
          severity: "critical",
          namespace: "birmel",
        },
        annotations: {
          summary: "Birmel is down",
          runbook_url: "https://example.com/runbook",
        },
        startsAt: ago(2),
        status: { state: "active", silencedBy: [], inhibitedBy: [] },
      },
    ],
    [
      {
        id: "s1",
        status: { state: "active" },
        matchers: [],
        startsAt: ago(1),
        endsAt: ago(-1),
        createdBy: "jerred",
        comment: "maintenance",
      },
    ],
    context,
  ),
  kubernetes: mapKubernetes(
    [
      {
        name: "liskov",
        ready: false,
        readySince: ago(1),
        osImage: "Talos",
        kubeletVersion: "v1",
      },
    ],
    [
      {
        namespace: "birmel",
        name: "birmel-1",
        phase: "Running",
        createdAt: ago(3),
        ownerKind: "ReplicaSet",
        restarts: 9,
        problem: "app: CrashLoopBackOff",
        stuck: true,
      },
    ],
    context,
  ),
  argocd: mapArgoApplications(
    [
      {
        name: "birmel",
        project: "default",
        destinationNamespace: "birmel",
        sync: "OutOfSync",
        health: "Degraded",
        revision: SHA,
        history: [
          {
            id: 3,
            revision: SHA,
            deployedAt: ago(1),
            deployStartedAt: undefined,
          },
        ],
        operation: {
          phase: "Failed",
          message: "hook failed",
          startedAt: ago(1),
          finishedAt: ago(0.9),
        },
      },
    ],
    new Map([["birmel", new Date(ago(1))]]),
    context,
  ),
  talos: mapTalos(
    [{ node: "10.0.0.1", stage: "booting", ready: false, unmetConditions: [] }],
    [{ node: "10.0.0.1", service: "etcd", running: false, healthy: false }],
  ),
  ci: mapCi(
    {
      latest: undefined,
      verdict: {
        number: 5,
        status: "failure",
        url: "https://woodpecker.sjer.red/repos/1/pipeline/5",
        commit: SHA,
        message: "broken",
        createdAt: ago(1),
        finishedAt: ago(0.5),
      },
    },
    context,
  ),
  github: mapGitHub(
    {
      open: [openPr],
      merged30d: [
        {
          number: 6,
          title: "fix(scout): merged",
          url: PR_URL,
          author: undefined,
          createdAt: ago(30),
          mergedAt: ago(20),
        },
      ],
      imagePins: [
        {
          oid: SHA,
          headline: "chore: bump pending image versions",
          committedAt: ago(5),
          url: `https://github.com/shepherdjerred/monorepo/commit/${SHA}`,
        },
      ],
    },
    context,
  ),
  renovate: (() => {
    const { counts: _counts, ...collection } = mapRenovate(
      {
        number: 481,
        url: "https://github.com/shepherdjerred/monorepo/issues/481",
        body: " - [ ] <!-- approve-branch=renovate/a -->update a\n - [ ] <!-- unpend-branch=renovate/b -->update b",
      },
      [{ ...openPr, number: 8, branch: "renovate/c" }],
    );
    return collection;
  })(),
  tracker: mapTracker(
    summarizeTracker([
      {
        id: "1",
        identifier: "SJ-1",
        title: "Triage me",
        url: "https://tracker.tailnet-1a49.ts.net/issues/SJ-1",
        createdAt: ago(10),
        team: "SJ",
        stateType: "triage",
      },
    ]),
  ),
  bugsink: mapBugsink(
    [
      {
        project: { id: 1, name: "Scout", slug: "scout-for-lol" },
        issues: [
          {
            id: "i1",
            projectId: 1,
            firstSeen: ago(2),
            lastSeen: ago(1),
            events: 4,
            type: "TypeError",
            value: "boom",
            transaction: "",
            muted: false,
          },
        ],
      },
    ],
    context,
  ),
  analytics: mapAnalytics(
    [{ siteKey: "scout-prod", host: "scout-for-lol.com", pageviews: 10 }],
    [{ host: "scout-for-lol.com", path: "/", pageviews: 10 }],
    context,
  ),
  probes: mapProbes(
    [
      sample(0, {
        job: "probe-x",
        namespace: "s3-static-sites",
        path: "/app/",
      }),
    ],
    context,
  ),
  logs: mapLogs([{ namespace: "temporal", lines: 40 }], context),
  traces: mapTraces(
    {
      traces: [
        {
          traceId: "t-error",
          rootServiceName: "birmel",
          rootTraceName: "job.aggregate-activity",
          startedAt: new Date(ago(10)),
          durationMs: 1200,
        },
      ],
      truncated: false,
    },
    {
      traces: [
        {
          traceId: "t-slow",
          rootServiceName: "openai",
          rootTraceName: "LLM Generation",
          startedAt: new Date(ago(5)),
          durationMs: 9000,
        },
      ],
      truncated: true,
    },
    context,
  ),
  maintenance: mapMaintenance(
    {
      certificates: [
        sample(86_400, { namespace: "mail", name: "mail-smtp-tls" }),
      ],
      probeCertificates: [sample(5 * 86_400, { instance: "https://sjer.red" })],
      filesystems: [sample(0.95, { instance: "torvalds", mountpoint: "/var" })],
      zpools: [sample(0.85, { zpool_name: "tank" })],
      veleroBackups: [sample(40 * 3600, { schedule: "nightly" })],
      cpu: [sample(0.4)],
      memory: [sample(0.6)],
    },
    [],
    [],
    now,
  ),
  temporal: mapTemporalSchedules(
    [
      {
        namespace: "prod",
        scheduleId: "nightly",
        workflowType: "runBackup",
        taskQueue: "infra",
        paused: false,
        observedAt: now.toISOString(),
        running: false,
        completedActions: [],
        actions: [
          {
            scheduledAt: ago(2),
            workflowId: "nightly-1",
            firstExecutionRunId: "r1",
            status: "FAILED",
            closedAt: ago(1),
          },
        ],
      },
    ],
    context,
  ),
  ai: mapAi(
    {
      clusterMtd: [sample(200)],
      billedToday: [sample(1.5)],
      gatewayCostMtd: [sample(12, { caller: "codex" })],
      gatewayTokens24h: [sample(1000)],
      clusterTokens24h: [sample(500)],
      quotas: [
        sample(0.97, {
          provider: "anthropic",
          window_id: "weekly",
          window_kind: "weekly",
        }),
      ],
      quotaResets: [
        sample(Date.parse(ago(-24)) / 1000, {
          provider: "anthropic",
          window_id: "weekly",
        }),
      ],
    },
    now,
  ),
};

describe("ops snapshot contract", () => {
  test("every mapper's output assembles into a schema-valid ingest", () => {
    const outcomes: OpsCollectorOutcome[] = SOURCE_IDS.map((source) => ({
      source,
      ok: true,
      result: {
        status: {
          source,
          ok: true,
          observedAt: now.toISOString(),
          durationMs: 1,
        },
        ...COLLECTIONS[source],
      },
    }));
    const ingest = buildOpsIngest({
      outcomes,
      now,
      lastSuccess: new Map(),
      secrets: [],
    });
    expect(() => OpsIngestSchema.parse(ingest)).not.toThrow();
    // Validate the wire form the dashboard receives, not the in-memory object.
    const wire = JSON.stringify(ingest.snapshot);
    expect(() => SnapshotSchema.parse(JSON.parse(wire))).not.toThrow();
    // Every source contributed at least one signal, so the check is not vacuous.
    const sourcesWithSignals = new Set(
      ingest.snapshot.sections.flatMap((section) =>
        section.signals.map((signal) => signal.source),
      ),
    );
    expect([...sourcesWithSignals].toSorted()).toEqual(
      [...SOURCE_IDS].toSorted(),
    );
    expect(ingest.snapshot.severity).toBe("error");
    expect(ingest.changes.length).toBeGreaterThan(0);
  });

  test("a failed source is redacted and duplicate changes collapse before validation", () => {
    const secret = "fixture-tracker-secret";
    const outcomes: OpsCollectorOutcome[] = SOURCE_IDS.map((source) => {
      if (source === "tracker") {
        return {
          source,
          ok: false,
          error: `tracker: HTTP 401\n  key ${secret}`,
        };
      }
      const collection = COLLECTIONS[source];
      return {
        source,
        ok: true,
        result: {
          status: {
            source,
            ok: true,
            observedAt: now.toISOString(),
            durationMs: 1,
          },
          ...collection,
          // A retried collector can resend the same change.
          changes: [...collection.changes, ...collection.changes],
        },
      };
    });
    const ingest = OpsIngestSchema.parse(
      buildOpsIngest({
        outcomes,
        now,
        lastSuccess: new Map([["tracker", ago(0.1)]]),
        secrets: [secret],
      }),
    );
    const tracker = ingest.snapshot.sources.find(
      (status) => status.source === "tracker",
    );
    expect(tracker).toMatchObject({
      ok: false,
      error: "tracker: HTTP 401 key ***",
      lastSuccessAt: ago(0.1),
    });
    expect(JSON.stringify(ingest)).not.toContain(secret);
    const keys = ingest.changes.map(
      (change) => `${change.source}:${change.externalId}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBe(
      SOURCE_IDS.reduce(
        (total, source) => total + COLLECTIONS[source].changes.length,
        0,
      ) - COLLECTIONS.tracker.changes.length,
    );
    expect(
      ingest.snapshot.sections.find((section) => section.id === "work")
        ?.severity,
    ).toBe("unknown");
    expect(ingest.changes.some((change) => change.kind === "alert-open")).toBe(
      false,
    );
  });
});
