import { App, Chart } from "cdk8s";
import { describe, expect, it } from "vitest";
import { createWoodpeckerServer } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/index.ts";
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

it("configures Woodpecker to verify the absolute DNS name with the mounted CA", () => {
  const chart = new Chart(new App(), "woodpecker", { namespace: "woodpecker" });
  createWoodpeckerServer(chart);

  expect(chart.toJson()).toContainEqual(
    expect.objectContaining({
      kind: "Deployment",
      spec: expect.objectContaining({
        template: expect.objectContaining({
          spec: expect.objectContaining({
            containers: [
              expect.objectContaining({
                name: "woodpecker-server",
                env: expect.arrayContaining([
                  {
                    name: "WOODPECKER_DATABASE_DATASOURCE",
                    value: expect.stringMatching(
                      /@woodpecker-postgresql\.woodpecker\.svc\.cluster\.local\.:5432\/woodpecker_db\?sslmode=verify-full&sslrootcert=\/etc\/woodpecker\/postgres-ca\/ca\.crt$/,
                    ),
                  },
                ]),
                volumeMounts: expect.arrayContaining([
                  {
                    name: "homelab-ca",
                    mountPath: "/etc/woodpecker/postgres-ca",
                    readOnly: true,
                  },
                ]),
              }),
            ],
            volumes: expect.arrayContaining([
              {
                name: "homelab-ca",
                configMap: {
                  name: "homelab-ca-bundle",
                  items: [{ key: "ca.crt", path: "ca.crt" }],
                },
              },
            ]),
          }),
        }),
      }),
    }),
  );
});
