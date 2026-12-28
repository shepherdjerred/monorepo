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

const EnvEntrySchema = z.union([
  z.object({ name: z.string(), value: z.string() }),
  z.object({
    name: z.string(),
    valueFrom: z.object({
      secretKeyRef: z.object({ name: z.string(), key: z.string() }),
    }),
  }),
]);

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
            extraArgs: z.record(z.string(), z.string()),
            extraEnv: z.array(EnvEntrySchema),
            resources: z.object({ limits: z.object({ memory: z.string() }) }),
            queryFrontend: z.object({
              search: z.object({ concurrent_jobs: z.number() }),
            }),
            storage: z.object({
              trace: z.object({
                backend: z.string(),
                s3: z.object({
                  bucket: z.string(),
                  endpoint: z.string(),
                  region: z.string(),
                  access_key: z.string(),
                  secret_key: z.string(),
                  insecure: z.boolean(),
                  forcepathstyle: z.boolean(),
                }),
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

const OnePasswordItemSchema = z.object({
  kind: z.literal("OnePasswordItem"),
  metadata: z.object({ name: z.string(), namespace: z.string() }),
  spec: z.object({ itemPath: z.string() }),
});

const NetworkPolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({
    name: z.literal("tempo-netpol"),
    namespace: z.literal("tempo"),
  }),
  spec: z.object({
    egress: z.array(
      z.object({
        to: z.array(z.record(z.string(), z.unknown())),
        ports: z
          .array(z.object({ port: z.number(), protocol: z.string() }))
          .optional(),
      }),
    ),
  }),
});

function synthesizedDocuments() {
  const app = new App();
  createTempoApp(new Chart(app, "test"));
  return parseAllDocuments(app.synthYaml()).map((document) => document.toJS());
}

function tempoApplication() {
  const manifest = synthesizedDocuments()
    .map((document) => TempoApplicationSchema.safeParse(document))
    .find((result) => result.success);
  if (!manifest?.success)
    throw new Error("Tempo Application was not synthesized");
  return manifest.data;
}

describe("Tempo Argo CD application", () => {
  it("leaves Go memory headroom within the container limit", () => {
    const { tempo } = tempoApplication().spec.source.helm.valuesObject;
    expect(tempo.extraEnv).toContainEqual({
      name: "GOMEMLIMIT",
      value: "3GiB",
    });
    expect(tempo.resources.limits.memory).toBe("4Gi");
    expect(tempo.queryFrontend.search.concurrent_jobs).toBe(8);
  });

  it("uses grafana-community chart with SeaweedFS S3 backend, vParquet5 blob columns, and bounded compaction", () => {
    const { source } = tempoApplication().spec;
    expect(source.repoURL).toBe(
      "https://grafana-community.github.io/helm-charts",
    );
    expect(source.targetRevision).toBe("3.2.1");

    const { config, tempo } = source.helm.valuesObject;
    // The worker enforces both limits, so they must not live only in the
    // scheduler that plans its jobs.
    const workerConfig = config.slice(config.indexOf("backend_worker:"));
    expect(workerConfig).toContain("max_block_bytes: 67108864");
    expect(workerConfig).toMatch(/block_retention: .*tempo\.retention/u);
    expect(config).toContain("max_attribute_bytes: 50000000");

    expect(tempo.extraArgs).toEqual({ "config.expand-env": "true" });
    expect(tempo.extraEnv).toContainEqual({
      name: "AWS_ACCESS_KEY_ID",
      valueFrom: {
        secretKeyRef: {
          name: "tempo-seaweedfs-s3",
          key: "SEAWEEDFS_ACCESS_KEY_ID",
        },
      },
    });
    expect(tempo.extraEnv).toContainEqual({
      name: "AWS_SECRET_ACCESS_KEY",
      valueFrom: {
        secretKeyRef: {
          name: "tempo-seaweedfs-s3",
          key: "SEAWEEDFS_SECRET_ACCESS_KEY",
        },
      },
    });

    expect(tempo.storage.trace).toEqual({
      backend: "s3",
      s3: {
        bucket: "tempo-traces",
        endpoint: "seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
        region: "us-east-1",
        access_key: "${AWS_ACCESS_KEY_ID}",
        secret_key: "${AWS_SECRET_ACCESS_KEY}",
        insecure: true,
        forcepathstyle: true,
      },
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

  it("mirrors SeaweedFS S3 credentials and permits egress to seaweedfs-s3 on port 8333", () => {
    const documents = synthesizedDocuments();
    const s3Item = documents
      .map((document) => OnePasswordItemSchema.safeParse(document))
      .find(
        (result) =>
          result.success && result.data.metadata.name === "tempo-seaweedfs-s3",
      );
    expect(s3Item?.success).toBe(true);
    if (s3Item?.success) {
      expect(s3Item.data.metadata.namespace).toBe("tempo");
      expect(s3Item.data.spec.itemPath).toMatch(
        /^vaults\/[a-z0-9]+\/items\/vet52jaeh75chsalu6lulugium$/u,
      );
    }

    const netpol = documents
      .map((document) => NetworkPolicySchema.safeParse(document))
      .find((result) => result.success);
    expect(netpol?.success).toBe(true);
    if (netpol?.success) {
      expect(netpol.data.spec.egress).toContainEqual({
        to: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "seaweedfs" },
            },
            podSelector: {
              matchLabels: {
                "app.kubernetes.io/name": "seaweedfs",
                "app.kubernetes.io/instance": "seaweedfs",
                "app.kubernetes.io/component": "s3",
              },
            },
          },
        ],
        ports: [{ port: 8333, protocol: "TCP" }],
      });
    }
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
