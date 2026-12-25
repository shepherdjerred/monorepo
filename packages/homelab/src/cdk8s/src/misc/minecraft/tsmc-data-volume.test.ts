import { expect, test } from "vitest";
import { App, Chart, Testing } from "cdk8s";
import { createMinecraftTsmcResources } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/games/minecraft-tsmc.ts";

test("the companion chart grows the server's existing world claim in place", () => {
  const chart = new Chart(new App(), "test");
  createMinecraftTsmcResources(chart);

  const claims = Testing.synth(chart).filter(
    (manifest) => manifest.kind === "PersistentVolumeClaim",
  );

  expect(claims).toEqual([
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: "datadir-minecraft-tsmc-0",
        namespace: "minecraft-tsmc",
        labels: {
          "velero.io/backup": "enabled",
          "velero.io/exclude-from-backup": "false",
        },
        annotations: { "argocd.argoproj.io/sync-options": "Prune=false" },
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        storageClassName: "zfs-ssd",
        resources: { requests: { storage: "224Gi" } },
      },
    },
  ]);
});
