import { App, Chart, Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { createScoutPostgreSQLDatabase } from "./scout-db.ts";

describe("Scout PostgreSQL certificate", () => {
  test.each(["beta", "prod"] as const)(
    "serves the certificate and requires TLS over TCP for %s",
    (stage) => {
      const namespace = `scout-${stage}`;
      const service = `${namespace}-postgresql`;
      const chart = new Chart(new App(), namespace, { namespace });
      createScoutPostgreSQLDatabase(chart, stage);

      const manifests: unknown = Testing.synth(chart);
      expect(manifests).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "Certificate",
            metadata: expect.objectContaining({ name: service, namespace }),
            spec: expect.objectContaining({
              secretName: `${service}-tls`,
              dnsNames: [`${service}.${namespace}.svc.cluster.local`],
              issuerRef: { kind: "ClusterIssuer", name: "homelab-ca-issuer" },
            }),
          }),
          expect.objectContaining({
            kind: "postgresql",
            spec: expect.objectContaining({
              patroni: expect.objectContaining({
                pg_hba: [
                  "hostssl postgres postgres all md5",
                  "hostssl scout scout all scram-sha-256",
                  "hostssl replication standby all scram-sha-256",
                  "local all all trust",
                ],
              }),
              spiloFSGroup: 103,
              tls: {
                secretName: `${service}-tls`,
                certificateFile: "tls.crt",
                privateKeyFile: "tls.key",
              },
            }),
          }),
        ]),
      );
    },
  );
});
