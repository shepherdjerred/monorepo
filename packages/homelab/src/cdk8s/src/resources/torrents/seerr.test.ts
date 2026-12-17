import { beforeEach, describe, expect, test } from "vitest";
import { App, Chart } from "cdk8s";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import { createSeerrDeployment } from "./seerr.ts";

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
          metadata: expect.objectContaining({
            annotations: expect.objectContaining({
              "argocd.argoproj.io/sync-options": "Force=true,Replace=true",
            }),
          }),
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
