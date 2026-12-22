import { describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { createTempoApp } from "./tempo.ts";

const DedicatedColumnSchema = z.object({
  name: z.string(),
  scope: z.string(),
  type: z.string(),
  options: z.array(z.string()),
});

const TempoApplicationSchema = z.object({
  kind: z.literal("Application"),
  metadata: z.object({
    name: z.literal("tempo"),
    annotations: z.record(z.string(), z.string()),
  }),
  spec: z.object({
    source: z.object({
      repoURL: z.string(),
      chart: z.literal("tempo"),
      targetRevision: z.string(),
      helm: z.object({
        valuesObject: z.object({
          config: z.string(),
          persistence: z.object({
            enabled: z.boolean(),
            storageClassName: z.string(),
            size: z.string(),
          }),
          tempo: z.object({
            retention: z.string(),
            memBallastSizeMbs: z.number(),
            extraEnv: z.array(
              z.object({ name: z.string(), value: z.string() }),
            ),
            resources: z.object({ limits: z.object({ memory: z.string() }) }),
            queryFrontend: z.object({
              search: z.object({ concurrent_jobs: z.number() }),
            }),
            storage: z.object({
              trace: z.object({
                backend: z.string(),
                local: z.object({ path: z.string() }),
                wal: z.object({ path: z.string() }),
                block: z.object({
                  version: z.string(),
                  parquet_row_group_size_bytes: z.number(),
                  parquet_dedicated_columns: z.array(DedicatedColumnSchema),
                }),
              }),
            }),
          }),
        }),
      }),
    }),
    ignoreDifferences: z.array(
      z.object({
        group: z.literal("apps"),
        kind: z.literal("StatefulSet"),
        name: z.literal("tempo"),
        namespace: z.literal("tempo"),
        jsonPointers: z.array(z.string()),
      }),
    ),
    syncPolicy: z.object({ syncOptions: z.array(z.string()) }),
  }),
});

function tempoApplication() {
  const app = new App();
  createTempoApp(new Chart(app, "test"));
  const manifest = parseAllDocuments(app.synthYaml())
    .map((document) => TempoApplicationSchema.safeParse(document.toJS()))
    .find((result) => result.success);
  if (!manifest?.success)
    throw new Error("Tempo Application was not synthesized");
  return manifest.data;
}

describe("Tempo Argo CD application", () => {
  it("leaves Go memory headroom within the container limit", () => {
    const { tempo } = tempoApplication().spec.source.helm.valuesObject;
    expect(tempo.memBallastSizeMbs).toBe(0);
    expect(tempo.extraEnv).toContainEqual({
      name: "GOMEMLIMIT",
      value: "3GiB",
    });
    expect(tempo.resources.limits.memory).toBe("4Gi");
    expect(tempo.queryFrontend.search.concurrent_jobs).toBe(8);
  });

  it("uses grafana-community chart with vParquet5 blob columns and bounded compaction", () => {
    const { source } = tempoApplication().spec;
    expect(source.repoURL).toBe(
      "https://grafana-community.github.io/helm-charts",
    );
    expect(source.targetRevision).toBe("2.4.0");

    const { config, tempo } = source.helm.valuesObject;
    expect(config).toContain("max_block_bytes: 67108864");
    expect(config).toContain("max_attribute_bytes: 50000000");

    expect(tempo.storage.trace).toEqual({
      backend: "local",
      local: { path: "/var/tempo/traces" },
      wal: { path: "/var/tempo/wal" },
      block: {
        version: "vParquet5",
        parquet_row_group_size_bytes: 16_000_000,
        parquet_dedicated_columns: [
          "gen_ai.input.messages",
          "gen_ai.output.messages",
          "gen_ai.system_instructions",
          "gen_ai.input.tools",
          "gen_ai.tool.stdout",
          "gen_ai.tool.stderr",
        ].map((name) => ({
          name,
          scope: "span",
          type: "string",
          options: ["blob"],
        })),
      },
    });
  });

  it("configures 7-day retention and 256Gi NVMe persistence", () => {
    const { config, tempo, persistence } =
      tempoApplication().spec.source.helm.valuesObject;
    expect(config).toContain(
      'block_retention: {{ "{{" }} .Values.tempo.retention {{ "}}" }}',
    );
    expect(tempo.retention).toBe("168h");
    expect(persistence).toEqual({
      enabled: true,
      storageClassName: "zfs-ssd",
      size: "256Gi",
    });
  });

  it("delegates immutable PVC templates to the admission policy", () => {
    const manifest = tempoApplication();

    expect(manifest.metadata.annotations).toEqual({
      "argocd.argoproj.io/compare-options": "ServerSideDiff=false",
    });
    expect(manifest.spec.ignoreDifferences).toEqual([
      {
        group: "apps",
        kind: "StatefulSet",
        name: "tempo",
        namespace: "tempo",
        jsonPointers: ["/spec/volumeClaimTemplates"],
      },
    ]);
    expect(manifest.spec.syncPolicy.syncOptions).toContain(
      "RespectIgnoreDifferences=true",
    );
    expect(manifest.spec.syncPolicy.syncOptions).toContain(
      "ServerSideApply=true",
    );
    expect(manifest.spec.syncPolicy.syncOptions).not.toContain("Replace=true");
  });
});
