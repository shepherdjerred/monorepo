import { App, Chart, Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { createScoutPostgreSQLDatabase } from "./scout-db.ts";

describe("Scout PostgreSQL certificate", () => {
  test.each(["beta", "prod"] as const)(
    "provisions a certificate for the %s database service before using it",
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
        ]),
      );
    },
  );
});
