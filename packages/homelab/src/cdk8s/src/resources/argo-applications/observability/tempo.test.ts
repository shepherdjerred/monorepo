import { describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { createTempoApp } from "./tempo.ts";

const TempoApplicationSchema = z.object({
  kind: z.literal("Application"),
  metadata: z.object({
    name: z.literal("tempo"),
    annotations: z.record(z.string(), z.string()),
  }),
  spec: z.object({
    source: z.object({
      helm: z.object({
        valuesObject: z.object({
          tempo: z.object({
            memBallastSizeMbs: z.number(),
            extraEnv: z.array(
              z.object({ name: z.string(), value: z.string() }),
            ),
            resources: z.object({ limits: z.object({ memory: z.string() }) }),
            queryFrontend: z.object({
              search: z.object({ concurrent_jobs: z.number() }),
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
