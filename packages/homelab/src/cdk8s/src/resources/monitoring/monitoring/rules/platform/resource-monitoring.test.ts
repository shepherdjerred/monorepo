import { describe, expect, it } from "vitest";
import {
  CI_NODE_HOSTNAME,
  PROD_NODE_HOSTNAME,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { getArgoCDRuleGroups } from "./argocd.ts";
import { getEtcdCustomRuleGroups } from "./etcd-custom.ts";
import { getResourceMonitoringRuleGroups } from "./resource-monitoring.ts";
import { getBuildkitdRuleGroups } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/buildkitd.ts";
import { getFlagsRuleGroups } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/flags.ts";

describe("production burst-memory headroom alerts", () => {
  it.each([
    ["ProductionNodeMemoryAvailableLow", 17_179_869_184, "5m", "warning"],
    ["ProductionNodeMemoryAvailableCritical", 8_589_934_592, "1m", "critical"],
  ] as const)(
    "checks %s before host headroom is exhausted",
    (name, threshold, duration, severity) => {
      const alert = getResourceMonitoringRuleGroups()
        .flatMap((group) => group.rules ?? [])
        .find((rule) => rule.alert === name);
      expect(alert).toBeDefined();
      expect(alert?.expr.value).toBe(
        `max by (node) (node_memory_MemAvailable_bytes{node="${PROD_NODE_HOSTNAME}"}) < ${String(threshold)}`,
      );
      expect(alert?.for).toBe(duration);
      expect(alert?.labels?.["severity"]).toBe(severity);
    },
  );

  it("omits reservation-percentage and scale-to-zero wake alerts on torvalds", () => {
    const alerts = getResourceMonitoringRuleGroups()
      .flatMap((group) => group.rules ?? [])
      .map((rule) => rule.alert);
    expect(alerts).not.toContain("ProductionNodeMemoryRequestsHigh");
    expect(alerts).not.toContain("ProductionWakeCapacityInsufficient");
  });
});

it("warns when a Tracker app pod has been unschedulable for two minutes", () => {
  const rule = getResourceMonitoringRuleGroups()
    .flatMap((group) => group.rules ?? [])
    .find((candidate) => candidate.alert === "TrackerPodUnschedulable");
  expect(rule?.for).toBe("2m");
  expect(rule?.labels?.["severity"]).toBe("warning");
  expect(rule?.expr.value).toContain(
    'kube_pod_status_unschedulable{namespace="tracker"}) == 1',
  );
  expect(rule?.expr.value).toContain(
    'and on (namespace, pod) kube_pod_owner{namespace="tracker",owner_kind="ReplicaSet",owner_name=~"tracker-.+",owner_is_controller="true"}',
  );
});

describe("node PSI pressure alerts", () => {
  it.each([
    {
      name: "ProductionNodeMemoryStallWarning",
      node: PROD_NODE_HOSTNAME,
      metric: "node_pressure_memory_stalled_seconds_total",
      threshold: 0.05,
      duration: "5m",
      severity: "warning",
    },
    {
      name: "ProductionNodeMemoryStallCritical",
      node: PROD_NODE_HOSTNAME,
      metric: "node_pressure_memory_stalled_seconds_total",
      threshold: 0.2,
      duration: "2m",
      severity: "critical",
    },
    {
      name: "ProductionNodeCpuPressureHigh",
      node: PROD_NODE_HOSTNAME,
      metric: "node_pressure_cpu_waiting_seconds_total",
      threshold: 0.7,
      duration: "10m",
      severity: "warning",
    },
    {
      name: "ProductionNodeCpuPressureCritical",
      node: PROD_NODE_HOSTNAME,
      metric: "node_pressure_cpu_waiting_seconds_total",
      threshold: 0.9,
      duration: "5m",
      severity: "critical",
    },
    {
      name: "ProductionNodeIoStallHigh",
      node: PROD_NODE_HOSTNAME,
      metric: "node_pressure_io_stalled_seconds_total",
      threshold: 0.25,
      duration: "10m",
      severity: "warning",
    },
    {
      name: "LiskovNodeMemoryStallWarning",
      node: CI_NODE_HOSTNAME,
      metric: "node_pressure_memory_stalled_seconds_total",
      threshold: 0.05,
      duration: "5m",
      severity: "warning",
    },
    {
      name: "LiskovNodeMemoryStallCritical",
      node: CI_NODE_HOSTNAME,
      metric: "node_pressure_memory_stalled_seconds_total",
      threshold: 0.2,
      duration: "2m",
      severity: "critical",
    },
    {
      name: "LiskovNodeCpuPressureHigh",
      node: CI_NODE_HOSTNAME,
      metric: "node_pressure_cpu_waiting_seconds_total",
      threshold: 0.9,
      duration: "15m",
      severity: "warning",
    },
    {
      name: "LiskovNodeIoStallHigh",
      node: CI_NODE_HOSTNAME,
      metric: "node_pressure_io_stalled_seconds_total",
      threshold: 0.4,
      duration: "15m",
      severity: "warning",
    },
  ] as const)(
    "defines $name on $node using $metric",
    ({ name, node, metric, threshold, duration, severity }) => {
      const alert = getResourceMonitoringRuleGroups()
        .flatMap((group) => group.rules ?? [])
        .find((rule) => rule.alert === name);
      expect(alert).toBeDefined();
      expect(alert?.expr.value).toBe(
        `max by (node) (rate(${metric}{node="${node}"}[5m])) > ${String(threshold)}`,
      );
      expect(alert?.for).toBe(duration);
      expect(alert?.labels?.["severity"]).toBe(severity);
    },
  );
});

describe("production CPU thermal throttling alert", () => {
  it("counts throttle events over an hour instead of sustained temperature", () => {
    const alert = getResourceMonitoringRuleGroups()
      .flatMap((group) => group.rules ?? [])
      .find((rule) => rule.alert === "ProductionNodeCpuThermalThrottling");
    expect(alert?.expr.value).toBe(
      `max by (node) (increase(node_cpu_package_throttles_total{node="${PROD_NODE_HOSTNAME}"}[1h])) > 2000`,
    );
    expect(alert?.for).toBe("30m");
    expect(alert?.labels?.["severity"]).toBe("warning");
  });
});

function securityRules() {
  const groups = getResourceMonitoringRuleGroups();
  const group = groups.find(
    (candidate) => candidate.name === "resource-security-monitoring",
  );
  if (group?.rules === undefined) {
    throw new Error("expected resource-security-monitoring rules");
  }
  return group.rules;
}

describe("CriticalSystemLoad alert", () => {
  it("fires on node_load1, not the slower node_load15 UnusualSystemLoad uses", () => {
    const alert = securityRules().find(
      (rule) => rule.alert === "CriticalSystemLoad",
    );
    if (alert === undefined) {
      throw new Error("expected CriticalSystemLoad alert");
    }

    // expr is the generated IntOrString wrapper class; toJson unwraps .value.
    expect(alert.expr.value).toBe(
      'node_load1 > 8 * count by (instance) (node_cpu_seconds_total{mode="idle"})',
    );
    expect(alert.for).toBe("2m");
    expect(alert.labels?.["severity"]).toBe("critical");
  });

  it("keeps the existing slower UnusualSystemLoad alert as a separate, lower-severity signal", () => {
    const alert = securityRules().find(
      (rule) => rule.alert === "UnusualSystemLoad",
    );
    if (alert === undefined) {
      throw new Error("expected UnusualSystemLoad alert to still exist");
    }
    expect(JSON.stringify(alert)).toContain("node_load15");
  });
});

describe("liskov memory and Woodpecker admission alerts", () => {
  it("warns before the liskov eviction floor", () => {
    const group = getResourceMonitoringRuleGroups().find(
      (candidate) => candidate.name === "resource-liskov-memory-monitoring",
    );
    const alert = group?.rules?.find(
      (rule) => rule.alert === "LiskovMemoryAvailableLow",
    );
    expect(alert?.expr.value).toContain(`node="${CI_NODE_HOSTNAME}"`);
    expect(alert?.expr.value).toContain("8589934592");
    expect(alert?.for).toBe("1m");
  });

  it("keeps a critical signal for memory pressure and Kueue backlog", () => {
    const groups = getResourceMonitoringRuleGroups();
    const memory = groups
      .find(
        (candidate) => candidate.name === "resource-liskov-memory-monitoring",
      )
      ?.rules?.find((rule) => rule.alert === "LiskovMemoryPressure");
    const admission = groups
      .find(
        (candidate) =>
          candidate.name === "resource-woodpecker-admission-monitoring",
      )
      ?.rules?.find((rule) => rule.alert === "WoodpeckerKueueWorkloadsWaiting");
    expect(memory?.expr.value).toContain("MemoryPressure");
    expect(memory?.expr.value).toContain("4294967296");
    expect(memory?.for).toBeUndefined();
    expect(admission?.expr.value).toContain('cluster_queue="woodpecker"');
    expect(admission?.for).toBe("30m");
  });
});

describe("generic disk write alerts", () => {
  it("leaves liskov to the dedicated Woodpecker write-volume signal", () => {
    const rules = getResourceMonitoringRuleGroups().flatMap(
      (group) => group.rules ?? [],
    );
    for (const name of [
      "HighDiskWriteActivity",
      "SustainedDiskWriteActivity",
    ]) {
      const alert = rules.find((candidate) => candidate.alert === name);
      expect(alert?.expr.value).toContain('node!="liskov"');
    }
  });
});

describe("process-count anomaly alert", () => {
  it("is not defined, because CI bursts make a 7-day-mean ratio meaningless", () => {
    const rules = getResourceMonitoringRuleGroups().flatMap(
      (group) => group.rules ?? [],
    );
    expect(
      rules.find((rule) => rule.alert === "UnusualProcessCount"),
    ).toBeUndefined();
    expect(JSON.stringify(rules)).not.toContain("node_procs_running");
  });
});

describe("crypto-mining alerts", () => {
  it("keeps the CI node out of the generic PotentialCryptoMining rule", () => {
    const alert = securityRules().find(
      (rule) => rule.alert === "PotentialCryptoMining",
    );
    if (alert === undefined) {
      throw new Error("expected PotentialCryptoMining alert");
    }
    expect(alert.expr.value).toContain('node!="liskov"');
    expect(alert.expr.value).not.toContain('node="liskov"');
    expect(alert.expr.value).toContain("sum by (instance)");
  });

  it("keeps the dedicated CI-node signal active while Woodpecker jobs run", () => {
    const alert = securityRules().find(
      (rule) => rule.alert === "PotentialCryptoMiningCiNode",
    );
    if (alert === undefined) {
      throw new Error("expected PotentialCryptoMiningCiNode alert");
    }
    expect(alert.expr.value).toContain('node="liskov"');
    expect(alert.expr.value).toContain("sum by (instance)");
    expect(alert.expr.value).not.toContain('namespace="woodpecker"');
    expect(alert.expr.value).not.toContain('phase="Running"');
    expect(alert.expr.value).not.toContain("absent(");
    expect(alert.for).toBe("30m");
    expect(alert.labels?.["severity"]).toBe("critical");
  });
});

describe("memory leak alerts", () => {
  it("applies the 24-hour offset to every historical memory and ARC selector", () => {
    const groups = getResourceMonitoringRuleGroups();
    const memoryGroup = groups.find(
      (group) => group.name === "resource-memory-monitoring",
    );
    if (memoryGroup?.rules === undefined) {
      throw new Error("expected resource-memory-monitoring rules");
    }

    const alert = memoryGroup.rules.find(
      (rule) => rule.alert === "MemoryLeakSuspected",
    );
    if (alert === undefined) {
      throw new Error("expected MemoryLeakSuspected alert");
    }

    expect(alert.expr.value).toBe(
      [
        "((node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes) - on(instance) ",
        "group_left node_zfs_arc_size) - ((node_memory_MemTotal_bytes offset 24h - ",
        "node_memory_MemAvailable_bytes offset 24h) - on(instance) group_left ",
        "node_zfs_arc_size offset 24h) > 8589934592",
      ].join(""),
    );
  });
});

describe("predictive PVC capacity alerts", () => {
  it("excludes buildkitd-cache-liskov from PVCStorageHigh while keeping generic PVCs covered", () => {
    const rule = getResourceMonitoringRuleGroups()
      .find((group) => group.name === "resource-disk-monitoring")
      ?.rules?.find((candidate) => candidate.alert === "PVCStorageHigh");
    expect(rule).toBeDefined();
    expect(rule?.expr.value).toBe(
      '((kubelet_volume_stats_used_bytes / kubelet_volume_stats_capacity_bytes) > 0.9) unless on (namespace, persistentvolumeclaim) kubelet_volume_stats_used_bytes{namespace="buildkitd",persistentvolumeclaim="buildkitd-cache-liskov"}',
    );
    expect(rule?.for).toBe("10m");
    expect(rule?.labels?.["severity"]).toBe("warning");
  });

  it("deduplicates kubelet series, applies a 50% floor only to 60d warnings, and keeps 14d critical unconditional", () => {
    const rules = getResourceMonitoringRuleGroups().find(
      (group) => group.name === "resource-disk-monitoring",
    )?.rules;
    if (rules === undefined) {
      throw new Error("expected resource-disk-monitoring rules");
    }

    const warning = rules.find(
      (rule) => rule.alert === "PVCProjectedFullWithin60Days",
    );
    const critical = rules.find(
      (rule) => rule.alert === "PVCProjectedFullWithin14Days",
    );
    expect(warning?.expr.value).toContain(
      "max by (namespace, persistentvolumeclaim) (kubelet_volume_stats_available_bytes)",
    );
    expect(warning?.expr.value).toContain(
      "max by (namespace, persistentvolumeclaim) (-deriv(kubelet_volume_stats_available_bytes[7d]))",
    );
    expect(warning?.expr.value).toContain(
      "max by (namespace, persistentvolumeclaim) (last_over_time(kubelet_volume_stats_used_bytes[12h] offset 7d))",
    );
    expect(warning?.expr.value).toContain(
      "((1 - max by (namespace, persistentvolumeclaim) (kubelet_volume_stats_available_bytes) / max by (namespace, persistentvolumeclaim) (kube_persistentvolumeclaim_resource_requests_storage_bytes)) >= 0.5)",
    );
    expect(warning?.expr.value).toContain("< 5184000");
    expect(warning?.for).toBe("6h");
    expect(warning?.labels?.["severity"]).toBe("warning");
    expect(critical?.expr.value).toContain("< 1209600");
    expect(critical?.expr.value).toContain(
      "max by (namespace, persistentvolumeclaim) (last_over_time(kubelet_volume_stats_used_bytes[12h] offset 7d))",
    );
    expect(critical?.expr.value).not.toContain(">= 0.5");
    expect(critical?.for).toBe("6h");
    expect(critical?.labels?.["severity"]).toBe("critical");
    for (const rule of [warning, critical]) {
      expect(rule?.expr.value).toContain(
        'kubelet_volume_stats_used_bytes{namespace="ci-cache",persistentvolumeclaim="ci-cache-liskov"}',
      );
    }
  });
});

describe("snapshot-aware ZFS PVC capacity alerts", () => {
  it("joins ZFS dataset quota usage to the Bound claim's namespace and PVC labels", () => {
    const rules = getResourceMonitoringRuleGroups().find(
      (group) => group.name === "resource-zfs-pvc-monitoring",
    )?.rules;
    const warning = rules?.find((rule) => rule.alert === "ZfsPVCStorageHigh");
    const critical = rules?.find(
      (rule) => rule.alert === "ZfsPVCStorageCritical",
    );

    expect(warning?.expr.value).toContain("zfs_dataset_used_bytes");
    expect(warning?.expr.value).toContain("zfs_dataset_available_bytes");
    expect(warning?.expr.value).toContain("kube_persistentvolumeclaim_info");
    expect(warning?.expr.value).toContain(
      "group_left(namespace, persistentvolumeclaim)",
    );
    // A restore namespace's claim can name the live PV's volume; only the
    // Bound claim owns the dataset, and the dedupe is by phase, never by
    // claim or namespace name.
    for (const rule of [warning, critical]) {
      expect(rule?.expr.value).toContain(
        'kube_persistentvolumeclaim_status_phase{phase="Bound"} == 1',
      );
      expect(rule?.expr.value).toContain(
        "* on (namespace, persistentvolumeclaim) group_left()",
      );
      expect(rule?.expr.value).not.toContain("restore");
    }
    expect(warning?.expr.value).toContain("> 0.75");
    expect(warning?.expr.value).toContain(
      "unless on (namespace, persistentvolumeclaim)",
    );
    expect(warning?.expr.value).toContain(
      'namespace="buildkitd",persistentvolumeclaim=~"buildkitd-cache.*"',
    );
    expect(warning?.for).toBe("15m");
    expect(critical?.expr.value).toContain("> 0.90");
    expect(critical?.expr.value).toContain(
      "unless on (namespace, persistentvolumeclaim)",
    );
    expect(critical?.expr.value).toContain(
      'namespace="buildkitd",persistentvolumeclaim=~"buildkitd-cache.*"',
    );
    expect(critical?.for).toBe("5m");
  });
});

describe("dedicated BuildKit cache capacity alert", () => {
  it("keeps the designed cache policy at 90 percent for one hour", () => {
    const alert = getBuildkitdRuleGroups()
      .flatMap((group) => group.rules ?? [])
      .find((rule) => rule.alert === "BuildkitdCacheVolumeFilling");
    expect(alert?.expr.value).toContain('namespace="buildkitd"');
    expect(alert?.expr.value).toContain("> 0.9");
    expect(alert?.for).toBe("1h");
    expect(alert?.annotations?.["description"]).toContain(
      "GC keeps 480Gi of 600Gi",
    );
  });
});

describe("feature flag provider readiness alert", () => {
  it("uses the recoverable readiness gauge instead of historical errors", () => {
    const alert = getFlagsRuleGroups()
      .flatMap((group) => group.rules ?? [])
      .find((rule) => rule.alert === "FeatureFlagProviderInitFailing");
    expect(alert?.expr.value).toBe(
      "(feature_flag_provider_ready == 0) and on (job, instance) feature_flag_provider_info",
    );
    expect(
      (
        alert?.annotations?.["description"] ?? alert?.annotations?.["message"]
      )?.trim().length ?? 0,
    ).toBeGreaterThan(0);
  });
});

describe("Argo CD comparison error alert", () => {
  it("alerts within 15 minutes when an Application enters sync_status Unknown", () => {
    const rules = getArgoCDRuleGroups().flatMap((group) => group.rules ?? []);
    const comparisonError = rules.find(
      (rule) => rule.alert === "ArgoAppComparisonError",
    );
    expect(comparisonError?.expr.value).toBe(
      'argocd_app_info{sync_status="Unknown"} == 1',
    );
    expect(comparisonError?.for).toBe("15m");
    expect(comparisonError?.labels).toEqual({ severity: "warning" });
  });
});

describe("platform alert annotation contract", () => {
  it("defines summary and description without legacy message or bracket prefixes", () => {
    const groups = [
      ...getArgoCDRuleGroups(),
      ...getEtcdCustomRuleGroups(),
      ...getResourceMonitoringRuleGroups(),
    ];
    const alertRules = groups
      .flatMap((group) => group.rules ?? [])
      .filter((rule) => rule.alert !== undefined);

    expect(alertRules.length).toBeGreaterThan(0);
    for (const rule of alertRules) {
      const summary = rule.annotations?.["summary"];
      const description = rule.annotations?.["description"];
      expect(
        summary?.trim().length ?? 0,
        `${String(rule.alert)} summary`,
      ).toBeGreaterThan(0);
      expect(
        description?.trim().length ?? 0,
        `${String(rule.alert)} description`,
      ).toBeGreaterThan(0);
      expect(
        rule.annotations?.["message"],
        `${String(rule.alert)} message`,
      ).toBeUndefined();
      expect(summary?.startsWith("["), `${String(rule.alert)} bracket`).toBe(
        false,
      );
      const unescapedSummary = (summary ?? "")
        .replaceAll('{{ "{{" }}', "{{")
        .replaceAll('{{ "}}" }}', "}}");
      expect(
        unescapedSummary.length,
        `${String(rule.alert)} summary length (${unescapedSummary})`,
      ).toBeLessThanOrEqual(90);
      // Every Go template directive must be Helm-escaped via {{ "{{" }} / {{ "}}" }}.
      for (const text of [summary ?? "", description ?? ""]) {
        const stripped = text
          .replaceAll('{{ "{{" }}', "")
          .replaceAll('{{ "}}" }}', "");
        expect(stripped, `${String(rule.alert)} unescaped {{`).not.toContain(
          "{{",
        );
        expect(stripped, `${String(rule.alert)} unescaped }}`).not.toContain(
          "}}",
        );
      }
    }
  });
});
