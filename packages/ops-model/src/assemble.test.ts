import { describe, expect, test } from "vitest";
import {
  applyFreshness,
  assembleSnapshot,
  findSection,
  needsMeSignals,
  newSignals,
  requireMetric,
  SECTION_DEFINITIONS,
} from "@shepherdjerred/ops-model/assemble.ts";
import {
  SOURCE_IDS,
  type SourceStatus,
} from "@shepherdjerred/ops-model/snapshot.ts";

const generatedAt = new Date("2026-09-24T12:00:00.000Z");

function sources(failed: readonly string[] = []): SourceStatus[] {
  return SOURCE_IDS.map((source) => ({
    source,
    ok: !failed.includes(source),
    observedAt: generatedAt.toISOString(),
    durationMs: 10,
    ...(failed.includes(source) ? { error: "timeout" } : {}),
  }));
}

describe("assembleSnapshot", () => {
  test("every section covers only known sources and every source has a section", () => {
    const covered = new Set(SECTION_DEFINITIONS.flatMap((d) => d.sources));
    expect([...covered].toSorted()).toEqual([...SOURCE_IDS].toSorted());
  });

  test("a healthy snapshot is ok with an all-clear summary", () => {
    const snapshot = assembleSnapshot({
      generatedAt,
      sources: sources(),
      signals: [],
      metrics: [],
    });
    expect(snapshot.severity).toBe("ok");
    expect(snapshot.summary).toBe("All systems healthy");
    expect(snapshot.sections.map((s) => s.id)).toEqual(
      SECTION_DEFINITIONS.map((d) => d.id),
    );
  });

  test("a failed source makes its section unknown, never green", () => {
    const snapshot = assembleSnapshot({
      generatedAt,
      sources: sources(["tracker"]),
      signals: [],
      metrics: [],
    });
    const work = findSection(snapshot, "work");
    expect(work.severity).toBe("unknown");
    expect(work.summary).toContain("no data from tracker");
    expect(snapshot.severity).toBe("unknown");
  });

  test("a source missing from the report is treated as failed", () => {
    const snapshot = assembleSnapshot({
      generatedAt,
      sources: sources().filter((status) => status.source !== "bugsink"),
      signals: [],
      metrics: [],
    });
    expect(findSection(snapshot, "errors").severity).toBe("unknown");
  });

  test("Work stays available before Experiments is configured", () => {
    const snapshot = assembleSnapshot({
      generatedAt,
      sources: sources().filter((status) => status.source !== "experiments"),
      signals: [],
      metrics: [],
    });
    expect(findSection(snapshot, "work")).toMatchObject({
      sources: ["tracker"],
      severity: "ok",
    });
  });

  test("a configured Experiments outage is visible in Work", () => {
    const snapshot = assembleSnapshot({
      generatedAt,
      sources: sources(["experiments"]),
      signals: [],
      metrics: [],
    });
    expect(findSection(snapshot, "work")).toMatchObject({
      sources: ["tracker", "experiments"],
      severity: "unknown",
      summary: "no data from experiments",
    });
  });

  test("signals roll up worst-first and needsMe is counted", () => {
    const snapshot = assembleSnapshot({
      generatedAt,
      sources: sources(),
      signals: [
        {
          id: "renovate:approve:foo",
          source: "renovate",
          section: "delivery",
          kind: "renovate-approval",
          severity: "info",
          needsMe: true,
          title: "Approve foo",
        },
        {
          id: "ci:main",
          source: "ci",
          section: "delivery",
          kind: "ci-pipeline",
          severity: "error",
          needsMe: false,
          title: "main is failing",
          since: "2026-09-24T11:00:00.000Z",
        },
      ],
      metrics: [
        {
          section: "delivery",
          id: "github.prs.open",
          label: "Open PRs",
          value: 4,
          unit: "count",
          severity: "ok",
          source: "github",
        },
      ],
    });
    const delivery = findSection(snapshot, "delivery");
    expect(delivery.severity).toBe("error");
    expect(delivery.signals.map((s) => s.id)).toEqual([
      "ci:main",
      "renovate:approve:foo",
    ]);
    expect(delivery.summary).toBe(
      "1 issue · 1 informational signal · 1 waiting on you",
    );
    expect(requireMetric(delivery, "github.prs.open").value).toBe(4);
    expect(() => requireMetric(delivery, "missing")).toThrow(/no metric/);
    expect(needsMeSignals(snapshot).map((s) => s.id)).toEqual([
      "renovate:approve:foo",
    ]);
    expect(newSignals(snapshot, new Set(["ci:main"])).map((s) => s.id)).toEqual(
      ["renovate:approve:foo"],
    );
    expect(snapshot.summary).toContain("Delivery");
  });

  test("informational errors do not receive an all-clear summary", () => {
    const snapshot = assembleSnapshot({
      generatedAt,
      sources: sources(),
      signals: [
        {
          id: "bugsink:historical",
          source: "bugsink",
          section: "errors",
          kind: "unresolved-error",
          severity: "info",
          needsMe: false,
          title: "Historical unresolved issue",
        },
      ],
      metrics: [],
    });
    expect(findSection(snapshot, "errors").summary).toBe(
      "1 informational signal",
    );
    expect(snapshot.summary).toBe(
      "No areas need attention · informational data available",
    );
  });

  test.each(["info", "warning"] as const)(
    "metric-only %s sections report their actual status",
    (severity) => {
      const snapshot = assembleSnapshot({
        generatedAt,
        sources: sources(),
        signals: [],
        metrics: [
          {
            section: "errors",
            source: "bugsink",
            id: "errors.count",
            label: "Errors",
            value: 1,
            unit: "count",
            severity,
          },
        ],
      });
      expect(findSection(snapshot, "errors").summary).toBe(
        severity === "info"
          ? "Informational data available"
          : "Metrics need attention",
      );
      expect(snapshot.summary).not.toBe("All systems healthy");
    },
  );

  test("rejects a signal that breaks the contract", () => {
    expect(() =>
      assembleSnapshot({
        generatedAt,
        sources: sources(),
        signals: [
          {
            id: "",
            source: "ci",
            section: "delivery",
            kind: "x",
            severity: "ok",
            needsMe: false,
            title: "t",
          },
        ],
        metrics: [],
      }),
    ).toThrow();
  });
});

describe("assembleSnapshot mixed metric attention", () => {
  test.each(["unknown", "warning", "error"] as const)(
    "summarizes %s metrics alongside informational signals",
    (severity) => {
      const snapshot = assembleSnapshot({
        generatedAt,
        sources: sources(),
        signals: [
          {
            id: "bugsink:historical",
            source: "bugsink",
            section: "errors",
            kind: "unresolved-error",
            severity: "info",
            needsMe: false,
            title: "Historical unresolved issue",
          },
        ],
        metrics: [
          {
            section: "errors",
            source: "bugsink",
            id: "errors.count",
            label: "Errors",
            value: 1,
            unit: "count",
            severity,
          },
        ],
      });
      const errors = findSection(snapshot, "errors");
      expect(errors.severity).toBe(severity);
      expect(errors.summary).toBe(
        "1 informational signal · Metrics need attention",
      );
      expect(snapshot.summary).toContain("need attention (Errors)");
    },
  );
});

describe("applyFreshness", () => {
  const snapshot = assembleSnapshot({
    generatedAt,
    sources: sources(),
    signals: [],
    metrics: [],
  });

  test("a fresh snapshot keeps its severity", () => {
    const fresh = applyFreshness(
      snapshot,
      new Date("2026-09-24T12:05:00.000Z"),
    );
    expect(fresh.stale).toBe(false);
    expect(fresh.severity).toBe("ok");
  });

  test("a stale snapshot degrades healthy sections to unknown", () => {
    const stale = applyFreshness(
      snapshot,
      new Date("2026-09-24T12:30:00.000Z"),
    );
    expect(stale.stale).toBe(true);
    expect(stale.severity).toBe("unknown");
    expect(stale.sections.every((s) => s.severity === "unknown")).toBe(true);
    expect(stale.summary).toMatch(/^Snapshot is 30 minutes old/);
  });
});

describe("needsMe deduplication", () => {
  test("deduplicates Alerts vs Maintenance failures while keeping both signals visible", () => {
    const snapshot = assembleSnapshot({
      generatedAt,
      sources: sources(),
      signals: [
        {
          id: "temporal:ci-maintenance:ci-images:blocked",
          source: "temporal",
          section: "maintenance",
          kind: "ci-maintenance-blocked",
          severity: "warning",
          needsMe: true,
          title: "CI maintenance ci-images blocked by pipeline #99",
          attributes: { maintenanceKind: "ci-images" },
        },
        {
          id: "alerts:CiMaintenanceStreamBlocked:-:prod:-:-:ci-images",
          source: "alerts",
          section: "alerts",
          kind: "alert",
          severity: "warning",
          needsMe: true,
          title: "CI maintenance stream ci-images is blocked",
          attributes: {
            alertname: "CiMaintenanceStreamBlocked",
            stream: "ci-images",
          },
        },
        {
          id: "maintenance:velero-outcome:velero:daily-backup",
          source: "maintenance",
          section: "maintenance",
          kind: "backup-failure",
          severity: "warning",
          needsMe: true,
          title: "Velero daily-backup: latest terminal backup Failed",
          attributes: { namespace: "velero", schedule: "daily-backup" },
        },
        {
          id: "alerts:VeleroBackupResourceFailed:-:daily-backup",
          source: "alerts",
          section: "alerts",
          kind: "alert",
          severity: "warning",
          needsMe: true,
          title: "Latest completed Velero backup failed for daily-backup",
          attributes: {
            alertname: "VeleroBackupResourceFailed",
            schedule: "daily-backup",
          },
        },
        {
          id: "maintenance:velero-outcome:velero:hourly-backup",
          source: "maintenance",
          section: "maintenance",
          kind: "backup-failure",
          severity: "warning",
          needsMe: true,
          title: "Velero hourly-backup: latest terminal backup Failed",
          attributes: { namespace: "velero", schedule: "hourly-backup" },
        },
        {
          id: "alerts:VeleroBackupFailing:-:hourly-backup",
          source: "alerts",
          section: "alerts",
          kind: "alert",
          severity: "error",
          needsMe: true,
          title: "Velero backup hourly-backup failing for over 12 hours",
          attributes: {
            alertname: "VeleroBackupFailing",
            schedule: "hourly-backup",
          },
        },
        {
          id: "temporal:schedule:prod:ci-extended-verify-nightly:failed",
          source: "temporal",
          section: "maintenance",
          kind: "schedule-failure",
          severity: "warning",
          needsMe: true,
          title:
            "prod/ci-extended-verify-nightly: latest terminal action failed",
          attributes: {
            temporalNamespace: "prod",
            scheduleId: "ci-extended-verify-nightly",
          },
        },
        {
          id: "alerts:TemporalScheduledCurrentFailure:-:prod:-:-:ci-extended-verify-nightly",
          source: "alerts",
          section: "alerts",
          kind: "alert",
          severity: "warning",
          needsMe: true,
          title: "Scheduled workflow ci-extended-verify-nightly failed",
          attributes: {
            alertname: "TemporalScheduledCurrentFailure",
            temporalNamespace: "prod",
            schedule: "ci-extended-verify-nightly",
          },
        },
      ],
      metrics: [],
    });

    // Critical alert wins for hourly-backup; Maintenance wins on warning ties.
    expect(needsMeSignals(snapshot).map((signal) => signal.id)).toEqual([
      "alerts:VeleroBackupFailing:-:hourly-backup",
      "temporal:ci-maintenance:ci-images:blocked",
      "maintenance:velero-outcome:velero:daily-backup",
      "temporal:schedule:prod:ci-extended-verify-nightly:failed",
    ]);
    // No signal is dropped from its section.
    expect(findSection(snapshot, "alerts").signals).toHaveLength(4);
    expect(findSection(snapshot, "maintenance").signals).toHaveLength(4);
    expect(snapshot.summary).toContain("4 waiting on you");
  });

  test("suppresses cascading lower-severity PVC alerts from needsMe while keeping independent PVCs", () => {
    const snapshot = assembleSnapshot({
      generatedAt,
      sources: sources(),
      signals: [
        {
          id: "alerts:PVCProjectedFullWithin14Days:media:qbittorrent-hdd-pvc",
          source: "alerts",
          section: "alerts",
          kind: "alert",
          severity: "error",
          needsMe: true,
          title: "PVC is projected to fill within 14 days",
          attributes: {
            alertname: "PVCProjectedFullWithin14Days",
            namespace: "media",
            persistentvolumeclaim: "qbittorrent-hdd-pvc",
          },
        },
        {
          id: "alerts:PVCProjectedFullWithin60Days:media:qbittorrent-hdd-pvc",
          source: "alerts",
          section: "alerts",
          kind: "alert",
          severity: "warning",
          needsMe: true,
          title: "PVC is projected to fill within 60 days",
          attributes: {
            alertname: "PVCProjectedFullWithin60Days",
            namespace: "media",
            persistentvolumeclaim: "qbittorrent-hdd-pvc",
          },
        },
        {
          id: "alerts:KubePersistentVolumeFillingUp:media:qbittorrent-hdd-pvc",
          source: "alerts",
          section: "alerts",
          kind: "alert",
          severity: "warning",
          needsMe: true,
          title: "PersistentVolume is filling up",
          attributes: {
            alertname: "KubePersistentVolumeFillingUp",
            namespace: "media",
            persistentvolumeclaim: "qbittorrent-hdd-pvc",
          },
        },
        {
          id: "alerts:PVCProjectedFullWithin60Days:temporal:pgdata-temporal-postgresql-0",
          source: "alerts",
          section: "alerts",
          kind: "alert",
          severity: "warning",
          needsMe: true,
          title: "PVC is projected to fill within 60 days",
          attributes: {
            alertname: "PVCProjectedFullWithin60Days",
            namespace: "temporal",
            persistentvolumeclaim: "pgdata-temporal-postgresql-0",
          },
        },
      ],
      metrics: [],
    });

    expect(needsMeSignals(snapshot).map((signal) => signal.id)).toEqual([
      "alerts:PVCProjectedFullWithin14Days:media:qbittorrent-hdd-pvc",
      "alerts:PVCProjectedFullWithin60Days:temporal:pgdata-temporal-postgresql-0",
    ]);
    // All four alerts remain visible in the Alerts section.
    expect(findSection(snapshot, "alerts").signals).toHaveLength(4);
  });
});
