import { App, Chart } from "cdk8s";
import { describe, expect, it } from "vitest";
import { createGrafanaPostgreSQLDatabase } from "./grafana-db.ts";
import { createWoodpeckerPostgreSQLDatabase } from "./woodpecker-db.ts";

describe("Spilo server certificates", () => {
  it.each([
    {
      name: "grafana-postgresql",
      namespace: "prometheus",
      dnsName: "grafana-postgresql",
      create: createGrafanaPostgreSQLDatabase,
    },
    {
      name: "woodpecker-postgresql",
      namespace: "woodpecker",
      dnsName: "woodpecker-postgresql.woodpecker.svc.cluster.local",
      create: createWoodpeckerPostgreSQLDatabase,
    },
  ])("issues the $name leaf before pointing Spilo at it", (cluster) => {
    const chart = new Chart(new App(), "postgres", {
      namespace: cluster.namespace,
    });
    cluster.create(chart);

    const secretName = `${cluster.name}-tls`;
    expect(chart.toJson()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "Certificate",
          metadata: expect.objectContaining({
            namespace: cluster.namespace,
            annotations: { "argocd.argoproj.io/sync-wave": "-1" },
          }),
          spec: expect.objectContaining({
            secretName,
            dnsNames: [cluster.dnsName],
            issuerRef: { name: "homelab-ca-issuer", kind: "ClusterIssuer" },
            privateKey: expect.objectContaining({ rotationPolicy: "Always" }),
          }),
        }),
        expect.objectContaining({
          kind: "postgresql",
          metadata: expect.objectContaining({ name: cluster.name }),
          spec: expect.objectContaining({
            spiloFSGroup: 103,
            tls: {
              secretName,
              certificateFile: "tls.crt",
              privateKeyFile: "tls.key",
            },
          }),
        }),
      ]),
    );
  });
});
