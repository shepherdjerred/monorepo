import { describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { createLokiApp, createLokiResources } from "./loki.ts";

const LokiApplicationSchema = z.object({
  kind: z.literal("Application"),
  metadata: z.object({
    name: z.literal("loki"),
    annotations: z.record(z.string(), z.string()),
  }),
  spec: z.object({
    ignoreDifferences: z.array(
      z.object({
        group: z.literal("apps"),
        kind: z.literal("StatefulSet"),
        name: z.literal("loki"),
        namespace: z.literal("loki"),
        jsonPointers: z.array(z.string()),
      }),
    ),
    syncPolicy: z.object({ syncOptions: z.array(z.string()) }),
  }),
});

const LokiValuesSchema = z.object({
  kind: z.literal("Application"),
  metadata: z.object({ name: z.literal("loki") }),
  spec: z.object({
    source: z.object({
      helm: z.object({ valuesObject: z.unknown() }),
    }),
  }),
});

const LokiRetentionSchema = z.object({
  loki: z.object({
    structuredConfig: z.object({
      pattern_ingester: z.object({
        tee_config: z.object({ batch_size: z.number() }),
      }),
    }),
    limits_config: z.object({
      retention_period: z.string(),
      max_query_bytes_read: z.string(),
    }),
    compactor: z.object({
      working_directory: z.string(),
      retention_enabled: z.literal(true),
      delete_request_store: z.string(),
    }),
  }),
});

const LokiRulesConfigMapSchema = z.object({
  kind: z.literal("ConfigMap"),
  metadata: z.object({ name: z.literal("loki-alert-rules") }),
  data: z.object({
    "alloy-rules.yaml": z.string(),
    "kubernetes-events-rules.yaml": z.string(),
    "seaweedfs-backup-rules.yaml": z.string(),
  }),
});

const LokiRuleFileSchema = z.object({
  groups: z.array(
    z.object({
      rules: z.array(
        z.object({
          alert: z.string(),
          expr: z.string(),
          for: z.string(),
          labels: z.object({ severity: z.string() }),
          annotations: z.object({ description: z.string() }),
        }),
      ),
    }),
  ),
});

/** One alert rule from a file of the synthesized `loki-alert-rules` ConfigMap. */
function lokiRule(
  file: keyof z.infer<typeof LokiRulesConfigMapSchema>["data"],
  alert: string,
) {
  const app = new App();
  createLokiApp(new Chart(app, "test"));
  const rulesConfigMap = parseAllDocuments(app.synthYaml())
    .map((document) => LokiRulesConfigMapSchema.safeParse(document.toJS()))
    .find((result) => result.success);
  if (!rulesConfigMap?.success) {
    throw new Error("loki-alert-rules ConfigMap was not synthesized");
  }
  // The file is YAML only after Helm has removed the braces' escapes.
  const rendered = rulesConfigMap.data.data[file]
    .replaceAll('{{ "{{" }}', "{{")
    .replaceAll('{{ "}}" }}', "}}");
  const rule = LokiRuleFileSchema.parse(parseAllDocuments(rendered)[0]?.toJS())
    .groups.flatMap((group) => group.rules)
    .find((entry) => entry.alert === alert);
  if (rule === undefined) throw new Error(`Missing ${alert}`);
  return rule;
}

function lokiValues(): unknown {
  const app = new App();
  const chart = new Chart(app, "test");
  createLokiApp(chart);
  const manifest = parseAllDocuments(app.synthYaml())
    .map((document) => LokiValuesSchema.safeParse(document.toJS()))
    .find((result) => result.success);
  if (!manifest?.success) {
    throw new Error("Loki Application was not synthesized");
  }
  return manifest.data.spec.source.helm.valuesObject;
}

describe("Loki Argo CD application", () => {
  it("delegates immutable PVC templates to the admission policy", () => {
    const app = new App();
    const chart = new Chart(app, "test");
    createLokiApp(chart);
    const manifest = parseAllDocuments(app.synthYaml())
      .map((document) => LokiApplicationSchema.safeParse(document.toJS()))
      .find((result) => result.success);
    if (!manifest?.success) {
      throw new Error("Loki Application was not synthesized");
    }

    expect(manifest.data.metadata.annotations).toEqual({
      "argocd.argoproj.io/compare-options": "ServerSideDiff=false",
    });
    expect(manifest.data.spec.ignoreDifferences).toEqual([
      {
        group: "apps",
        kind: "StatefulSet",
        name: "loki",
        namespace: "loki",
        jsonPointers: ["/spec/volumeClaimTemplates"],
      },
    ]);
    expect(manifest.data.spec.syncPolicy.syncOptions).toContain(
      "RespectIgnoreDifferences=true",
    );
    expect(manifest.data.spec.syncPolicy.syncOptions).not.toContain(
      "Replace=true",
    );
  });

  it("adopts and expands storage-loki-0 to 768Gi while keeping the Helm template size unchanged", () => {
    const app = new App();
    createLokiResources(new Chart(app, "loki-companion"));
    const claim = parseAllDocuments(app.synthYaml())
      .map((document) =>
        z
          .object({ kind: z.literal("PersistentVolumeClaim") })
          .loose()
          .safeParse(document.toJS()),
      )
      .find((result) => result.success)?.data;
    expect(claim).toEqual({
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: "storage-loki-0",
        namespace: "loki",
        annotations: {
          "argocd.argoproj.io/sync-wave": "-1",
          "argocd.argoproj.io/sync-options": "Prune=false",
        },
        labels: {
          "velero.io/backup": "disabled",
          "velero.io/exclude-from-backup": "true",
        },
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        storageClassName: "zfs-ssd",
        resources: { requests: { storage: "768Gi" } },
      },
    });

    const persistence = z
      .object({
        singleBinary: z.object({
          persistence: z.object({ size: z.string() }),
        }),
      })
      .parse(lokiValues());
    expect(persistence.singleBinary.persistence.size).toBe("128Gi");
  });

  it("enables compactor retention whenever a retention period is set", () => {
    // retention_period is inert without compactor.retention_enabled: Loki
    // keeps every log forever. Couple them so the period cannot regress
    // into an unbounded-growth config again.
    const retention = LokiRetentionSchema.parse(lokiValues());
    expect(retention.loki.limits_config.retention_period).toBe("90d");
    expect(retention.loki.compactor.retention_enabled).toBe(true);
    expect(retention.loki.compactor.working_directory).toBe(
      "/var/loki/compactor",
    );
    expect(retention.loki.compactor.delete_request_store).toBe("filesystem");
  });

  it("refuses a query too large for its memory, but not a day of all logs", () => {
    const limits = LokiRetentionSchema.parse(lokiValues()).loki.limits_config;
    // Loki's size parser accepts "GB", meaning GiB, and rejects "GiB".
    const limit = /^(\d+)GB$/u.exec(limits.max_query_bytes_read)?.[1];
    expect(Number(limit)).toBeGreaterThan(60);
    expect(Number(limit)).toBeLessThan(179);
  });

  it("alerts on the profiler's unwind-table rejection log per node", () => {
    const rule = lokiRule("alloy-rules.yaml", "AlloyUnwindInfoArrayFull");
    expect(rule.expr).toContain(
      '{namespace="alloy", container="alloy"} |= "unwind info array full"',
    );
    expect(rule.expr).toContain("sum by (namespace, pod, node_name)");
    expect(rule.labels.severity).toBe("warning");
  });

  it("alerts on a pod eviction from the event itself, naming pod and reason", () => {
    const rule = lokiRule(
      "kubernetes-events-rules.yaml",
      "KubernetesPodEvicted",
    );
    // The exporter sends `app` as its only stream label: its Loki sink does not
    // fill in templates, so the other fields are only in the JSON line.
    expect(rule.expr).toContain('{app="kubernetes-events"}\n');
    expect(rule.expr).toContain(String.raw`|= "\"reason\":\"Evicted\""`);
    // Without the parse stage the fields below do not exist and nothing matches.
    expect(rule.expr).toMatch(
      /\| json\n\s*\| involvedObject_kind="Pod"\n\s*\| involvedObject_namespace!~/u,
    );
    expect(rule.expr).toContain("sum by (namespace, pod, message)");
    // One event is enough: nothing has to persist.
    expect(rule.expr).toContain("[15m]");
    expect(rule.for).toBe("0m");
    expect(rule.labels.severity).toBe("warning");
    for (const label of ["namespace", "pod", "message"]) {
      expect(rule.annotations.description).toContain(`$labels.${label} `);
    }
  });

  it("leaves only disposable namespaces out of the eviction alert", () => {
    const { expr } = lokiRule(
      "kubernetes-events-rules.yaml",
      "KubernetesPodEvicted",
    );
    const pattern = /involvedObject_namespace!~"([^"]+)"/u.exec(expr)?.[1];
    if (pattern === undefined) throw new Error("Missing namespace filter");
    const disposable = new RegExp(`^(?:${pattern})$`, "u");
    for (const namespace of [
      "scout-prod",
      "temporal",
      "media",
      "prometheus",
      "tracker",
      "minecraft-tsmc-restore",
    ]) {
      expect(disposable.test(namespace), namespace).toBe(false);
    }
    for (const namespace of [
      "woodpecker-ci",
      "scout-beta",
      "pg18-rehearsal-scout-prod",
    ]) {
      expect(disposable.test(namespace), namespace).toBe(true);
    }
  });

  it("alerts on sustained filer.backup error lines", () => {
    const rule = lokiRule(
      "seaweedfs-backup-rules.yaml",
      "SeaweedFSBackupSinkErrors",
    );
    expect(rule.expr).toContain(
      '{namespace="seaweedfs", container="filer-backup"} |~ "^E[0-9]{4} "',
    );
    expect(rule.labels.severity).toBe("warning");
  });

  it("keeps pattern tee batches below the receiver message budget", () => {
    const config = LokiRetentionSchema.parse(lokiValues());
    // Pattern mining accepts lines up to 3,000 bytes. Reserve most of the
    // 4 MiB receiver budget for protobuf labels and metadata as well.
    expect(
      config.loki.structuredConfig.pattern_ingester.tee_config.batch_size *
        3000,
    ).toBeLessThan(2 * 1024 * 1024);
  });
});
