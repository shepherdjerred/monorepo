import { beforeEach, describe, expect, test } from "vitest";
import { App, Chart } from "cdk8s";
import { z } from "zod";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import { analyzeApplySafety } from "@shepherdjerred/homelab/scripts/argocd/argocd-apply-safety.ts";
import { createSeerrDeployment } from "./seerr.ts";

const SeerrDeploymentSchema = z
  .object({
    metadata: z
      .object({
        name: z.string(),
        annotations: z.record(z.string(), z.string()).optional(),
      })
      .loose(),
    spec: z
      .object({
        template: z
          .object({
            spec: z
              .object({
                containers: z.array(
                  z.object({ livenessProbe: z.unknown() }).loose(),
                ),
                volumes: z.array(z.unknown()),
              })
              .loose(),
          })
          .loose(),
      })
      .loose(),
  })
  .loose();

beforeEach(resetProbeRegistry);

describe("createSeerrDeployment", () => {
  test("trusts the cluster CA bundle and restarts when it changes", () => {
    const app = new App();
    const chart = new Chart(app, "media", {
      namespace: "media",
      disableResourceNameHashes: true,
    });
    createSeerrDeployment(chart);
    const manifests = chart.toJson();

    expect(
      manifests.filter(
        (manifest: { kind?: string }) => manifest.kind === "Certificate",
      ),
    ).toEqual([]);
    expect(manifests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "Deployment",
          spec: expect.objectContaining({
            template: expect.objectContaining({
              spec: expect.objectContaining({
                volumes: expect.arrayContaining([
                  {
                    name: "smtp-ca",
                    configMap: {
                      name: "homelab-ca-bundle",
                      items: [{ key: "ca.crt", path: "ca.crt" }],
                    },
                  },
                ]),
                containers: [
                  expect.objectContaining({
                    // Node loads a copy taken at start...
                    command: [
                      "/bin/sh",
                      "-c",
                      "cp /etc/seerr/smtp-ca/ca.crt /tmp/homelab-ca-loaded.crt && exec npm start",
                    ],
                    env: expect.arrayContaining([
                      {
                        name: "NODE_EXTRA_CA_CERTS",
                        value: "/tmp/homelab-ca-loaded.crt",
                      },
                    ]),
                    // ...and liveness fails once the bundle moves past it.
                    livenessProbe: expect.objectContaining({
                      exec: {
                        command: [
                          "/bin/sh",
                          "-c",
                          "cmp -s /etc/seerr/smtp-ca/ca.crt /tmp/homelab-ca-loaded.crt && wget -q -T 5 -O /dev/null http://127.0.0.1:5055/api/v1/settings/public",
                        ],
                      },
                    }),
                    volumeMounts: expect.arrayContaining([
                      {
                        name: "smtp-ca",
                        mountPath: "/etc/seerr/smtp-ca",
                        readOnly: true,
                      },
                    ]),
                  }),
                ],
              }),
            }),
          }),
        }),
      ]),
    );
  });

  test("declares one-time replacement intent for the liveness handler change", () => {
    const app = new App();
    const chart = new Chart(app, "media", {
      namespace: "media",
      disableResourceNameHashes: true,
    });
    createSeerrDeployment(chart);
    const target = SeerrDeploymentSchema.parse(
      chart
        .toJson()
        .find((manifest: { kind?: string }) => manifest.kind === "Deployment"),
    );
    // Config persists on the separate claim, not in the Deployment, so a
    // delete-and-recreate of the Deployment leaves it in place.
    expect(target.spec.template.spec.volumes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          persistentVolumeClaim: expect.objectContaining({
            claimName: expect.stringContaining("seerr-pvc"),
          }),
        }),
      ]),
    );

    // The live Deployment as #5617 left it: no sync options, httpGet liveness.
    const { annotations: _annotations, ...liveMetadata } = target.metadata;
    const live = structuredClone({ ...target, metadata: liveMetadata });
    for (const container of live.spec.template.spec.containers) {
      container.livenessProbe = {
        httpGet: { path: "/api/v1/settings/public", port: 5055 },
      };
    }
    const resource = (targetState: unknown) => ({
      group: "apps",
      kind: "Deployment",
      namespace: "media",
      name: target.metadata.name,
      liveState: JSON.stringify(live),
      targetState: JSON.stringify(targetState),
    });

    expect(target.metadata.annotations).toEqual(
      expect.objectContaining({
        "argocd.argoproj.io/sync-options": "Force=true,Replace=true",
      }),
    );
    expect(analyzeApplySafety([resource(target)])).toEqual([]);
    // Without the intent the preflight refuses exactly as in INC-137.
    expect(
      analyzeApplySafety([resource({ ...target, metadata: liveMetadata })]),
    ).toEqual([
      `apps/Deployment media/${target.metadata.name} changes /spec/template/spec/containers/[name=main]/livenessProbe handler from httpGet to exec; use a resource-scoped replace`,
    ]);
  });

  test("its egress policy reaches the mail broker's SMTP listener", () => {
    const app = new App();
    const chart = new Chart(app, "media", {
      namespace: "media",
      disableResourceNameHashes: true,
    });
    createSeerrDeployment(chart);

    expect(chart.toJson()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "NetworkPolicy",
          metadata: { name: "seerr-egress-netpol", namespace: "media" },
          spec: expect.objectContaining({
            policyTypes: ["Egress"],
            egress: expect.arrayContaining([
              {
                to: [
                  {
                    namespaceSelector: {
                      matchLabels: { "kubernetes.io/metadata.name": "mail" },
                    },
                    podSelector: { matchLabels: { app: "mail" } },
                  },
                ],
                ports: [{ port: 25, protocol: "TCP" }],
              },
            ]),
          }),
        }),
      ]),
    );
  });
});
