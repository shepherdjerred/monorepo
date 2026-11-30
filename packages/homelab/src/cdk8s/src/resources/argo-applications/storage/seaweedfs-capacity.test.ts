import { App, Chart } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createSeaweedfsApp } from "./seaweedfs.ts";

const ResourceSchema = z.object({
  kind: z.string(),
  metadata: z.object({ name: z.string() }).loose(),
  spec: z.unknown().optional(),
});

const ClaimMetadataSchema = z.object({
  name: z.enum(["data-filer-seaweedfs-filer-0", "data-seaweedfs-volume-0"]),
  namespace: z.literal("seaweedfs"),
  labels: z.record(z.string(), z.string()),
  annotations: z.record(z.string(), z.string()),
});

const ApplicationHelmValuesSchema = z.object({
  source: z.object({
    helm: z.object({ valuesObject: z.record(z.string(), z.unknown()) }),
  }),
});

function resources() {
  const app = new App();
  createSeaweedfsApp(new Chart(app, "seaweedfs-capacity"));
  return parseAllDocuments(app.synthYaml()).map((document) =>
    ResourceSchema.parse(document.toJSON()),
  );
}

function applicationValuesObject(synthesized = resources()) {
  const application = synthesized.find(
    (resource) => resource.kind === "Application",
  );
  return ApplicationHelmValuesSchema.parse(application?.spec).source.helm
    .valuesObject;
}

describe("SeaweedFS data-preserving capacity migration", () => {
  test("adopts only the existing filer/data claims without pruning or rebinding", () => {
    const claims = resources()
      .filter((resource) => resource.kind === "PersistentVolumeClaim")
      .map((claim) => ({
        ...claim,
        metadata: ClaimMetadataSchema.parse(claim.metadata),
      }));
    expect(claims.map((claim) => claim.metadata.name).sort()).toEqual([
      "data-filer-seaweedfs-filer-0",
      "data-seaweedfs-volume-0",
    ]);
    for (const claim of claims) {
      expect(claim.metadata.namespace).toBe("seaweedfs");
      expect(claim.metadata.annotations).toEqual({
        "argocd.argoproj.io/sync-wave": "-1",
        "argocd.argoproj.io/sync-options": "Prune=false",
      });
      // filer.backup copies SeaweedFS's objects; Velero skips its volumes.
      expect(claim.metadata.labels).toEqual({
        "velero.io/backup": "disabled",
        "velero.io/exclude-from-backup": "true",
      });
      const spec = z
        .object({
          accessModes: z.array(z.string()),
          storageClassName: z.string(),
          resources: z.object({
            requests: z.object({ storage: z.string() }),
          }),
        })
        .parse(claim.spec);
      expect(spec.accessModes).toEqual(["ReadWriteOnce"]);
      expect(spec.storageClassName).toBe("zfs-ssd");
      expect(spec.resources.requests.storage).toBe(
        claim.metadata.name === "data-filer-seaweedfs-filer-0"
          ? "4Gi"
          : "3072Gi",
      );
      expect(claim.spec).not.toHaveProperty("volumeName");
      expect(claim.spec).not.toHaveProperty("selector");
    }
    const namespace = z
      .object({
        metadata: z.object({
          annotations: z.record(z.string(), z.string()),
        }),
      })
      .parse(resources().find((resource) => resource.kind === "Namespace"));
    expect(namespace.metadata.annotations["argocd.argoproj.io/sync-wave"]).toBe(
      "-2",
    );
  });

  test("aligns immutable templates with the expanded claims and declares one-time replacement intent", () => {
    const valuesObject = applicationValuesObject();
    expect(valuesObject).toMatchObject({
      filer: { data: { size: "4Gi" } },
      volume: {
        dataDirs: [{ size: "3072Gi", maxVolumes: 1000 }],
        idx: { size: "50Gi" },
      },
      master: { data: { size: "1Gi" }, volumeSizeLimitMB: 30_000 },
    });
    // One-time Force/Replace for the immutable claim-template change (see
    // the expand-a-zfs-workload-volume how-to); a cleanup release removes
    // both annotations after the recreated StatefulSets are accepted.
    const expectedAnnotations = {
      "argocd.argoproj.io/sync-options": "Force=true,Replace=true",
    };
    expect(valuesObject["filer"]).toMatchObject({
      annotations: expectedAnnotations,
    });
    expect(valuesObject["volume"]).toMatchObject({
      annotations: expectedAnnotations,
    });
  });
});

describe("SeaweedFS Filer exposure boundary", () => {
  test("routes the tailnet UI through Basic auth while retaining internal Filer protocols", () => {
    const synthesized = resources();
    const authItem = synthesized.find(
      (resource) =>
        resource.kind === "OnePasswordItem" &&
        resource.metadata.name === "seaweedfs-filer-auth",
    );
    expect(JSON.stringify(authItem?.spec)).toContain(
      "zkvjvzfvj3zzhxq5pumebqdoiu",
    );

    const service = synthesized.find(
      (resource) =>
        resource.kind === "Service" &&
        resource.metadata.name === "seaweedfs-filer-ui",
    );
    expect(service?.spec).toMatchObject({
      ports: [{ port: 8888, targetPort: 8889 }],
    });

    const networkPolicy = synthesized.find(
      (resource) =>
        resource.kind === "NetworkPolicy" &&
        resource.metadata.name === "seaweedfs-filer-netpol",
    );
    const serializedPolicy = JSON.stringify(networkPolicy?.spec);
    expect(serializedPolicy).toContain("seaweedfs");
    expect(serializedPolicy).toContain("tailscale");
    expect(serializedPolicy).toContain("prometheus");
    expect(serializedPolicy).toContain("8889");
    expect(serializedPolicy).not.toContain('"port":8888');

    const valuesObject = applicationValuesObject(synthesized);
    const filer = z
      .object({
        sidecars: z.array(
          z
            .object({
              name: z.string(),
              env: z.array(z.object({ name: z.string() }).loose()),
            })
            .loose(),
        ),
        extraVolumes: z.string(),
      })
      .loose()
      .parse(valuesObject["filer"]);
    expect(filer.sidecars).toHaveLength(1);
    expect(filer.sidecars[0]?.name).toBe("authenticated-gateway");
    expect(filer.sidecars[0]?.env.map((entry) => entry.name)).toEqual([
      "CADDY_CONFIG",
      "SEAWEEDFS_FILER_BASIC_HASH",
    ]);
    expect(JSON.stringify(filer.sidecars[0])).toContain("basic_auth");
    expect(JSON.stringify(filer.sidecars[0])).toContain(
      "reverse_proxy 127.0.0.1:8888",
    );
    expect(filer.extraVolumes).toContain("filer-gateway-tmp");
  });
});
