import { describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { createMediaApp } from "./media.ts";
import { createMediaAppApp } from "./media-app.ts";
import {
  ARGOCD_PROJECTS,
  applicationProject,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/projects.ts";

const MediaApplicationSchema = z.object({
  kind: z.literal("Application"),
  metadata: z.object({ name: z.string() }),
  spec: z.object({
    destination: z.object({ namespace: z.string() }),
    source: z.object({ chart: z.string() }),
    syncPolicy: z.object({
      automated: z.object({ enabled: z.literal(true) }),
      syncOptions: z.array(z.string()),
    }),
  }),
});

describe("media Argo CD applications", () => {
  it("uses server-side apply for complete workload reconciliation", () => {
    const app = new App();
    const chart = new Chart(app, "test");
    createMediaApp(chart);
    const manifest = parseAllDocuments(app.synthYaml())
      .map((document) => MediaApplicationSchema.safeParse(document.toJS()))
      .find(
        (result) => result.success && result.data.metadata.name === "media",
      );
    if (!manifest?.success) {
      throw new Error("Media Application was not synthesized");
    }

    expect(manifest.data.spec.destination.namespace).toBe("media");
    expect(manifest.data.spec.source.chart).toBe("media");
    expect(manifest.data.spec.syncPolicy.syncOptions).toContain(
      "ServerSideApply=true",
    );
    expect(applicationProject("media", true)).toBe(ARGOCD_PROJECTS.workloads);
  });

  it("renders media-app in workloads project and media namespace with server-side apply", () => {
    const app = new App();
    const chart = new Chart(app, "test");
    createMediaAppApp(chart);
    const manifest = parseAllDocuments(app.synthYaml())
      .map((document) => MediaApplicationSchema.safeParse(document.toJS()))
      .find(
        (result) => result.success && result.data.metadata.name === "media-app",
      );
    if (!manifest?.success) {
      throw new Error("media-app Application was not synthesized");
    }

    expect(manifest.data.spec.destination.namespace).toBe("media");
    expect(manifest.data.spec.source.chart).toBe("media-app");
    expect(manifest.data.spec.syncPolicy.syncOptions).toEqual([
      "CreateNamespace=true",
      "ServerSideApply=true",
    ]);
    expect(applicationProject("media-app", true)).toBe(
      ARGOCD_PROJECTS.workloads,
    );
  });
});
