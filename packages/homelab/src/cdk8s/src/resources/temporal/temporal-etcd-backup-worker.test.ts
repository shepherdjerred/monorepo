import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  findTemporalResource,
  findTemporalWorkerContainer,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";
import { PROD_NODE_INTERNAL_IP } from "homelab/src/node-addresses.ts";

const WORKER = "temporal-temporal-etcd-backup-worker";

const resources = synthesizeTemporalResources(
  ".test-synth-temporal-etcd-backup-worker",
);

const PolicySchema = z.object({
  podSelector: z.object({
    matchLabels: z.record(z.string(), z.string()).optional(),
    matchExpressions: z
      .array(z.object({ values: z.array(z.string()) }).loose())
      .optional(),
  }),
  egress: z
    .array(
      z.object({
        to: z.array(z.unknown()).optional(),
        ports: z.array(z.object({ port: z.union([z.number(), z.string()]) })),
      }),
    )
    .optional(),
});

/** Every egress rule of every policy that selects the etcd-backup pod. */
function egressRules() {
  return resources
    .filter((resource) => resource.kind === "NetworkPolicy")
    .map((resource) => PolicySchema.parse(resource.spec))
    .filter(
      ({ podSelector: { matchLabels, matchExpressions } }) =>
        matchLabels?.["component"] === "etcd-backup-worker" ||
        matchExpressions?.some(({ values }) =>
          values.includes("etcd-backup-worker"),
        ) === true,
    )
    .flatMap((policy) => policy.egress ?? []);
}

describe("Temporal etcd backup isolation boundary", () => {
  test("only this pod holds the Talos backup and bucket credentials", () => {
    const others = resources.filter(
      (resource) =>
        resource.metadata.name !== WORKER &&
        resource.kind !== "OnePasswordItem",
    );
    expect(JSON.stringify(others)).not.toMatch(
      /"(?:secretName|name)":"temporal-etcd-backup(?:-bucket)?"/u,
    );
  });

  test("reads the public key but no shared Temporal credential", () => {
    const { container } = findTemporalWorkerContainer(resources, WORKER);
    const fromSecrets = container.env.flatMap((entry) =>
      JSON.stringify(entry).includes("secretKeyRef") ? [entry.name] : [],
    );
    expect(fromSecrets.toSorted()).toEqual([
      "ETCD_SNAPSHOT_AGE_RECIPIENT",
      "ETCD_SNAPSHOT_S3_ACCESS_KEY_ID",
      "ETCD_SNAPSHOT_S3_SECRET_ACCESS_KEY",
    ]);
  });

  test("keeps the plaintext database in memory", () => {
    const deployment = JSON.stringify(
      findTemporalResource(resources, "Deployment", WORKER).spec,
    );
    expect(deployment).toContain(
      '{"emptyDir":{"medium":"Memory","sizeLimit":"3072Mi"},"name":"etcd-snapshot"}',
    );
    expect(deployment).toContain('"mountPath":"/run/etcd-snapshot"');
  });

  test("reaches only the Talos API, public HTTPS and a worker's own needs", () => {
    const rules = egressRules();
    expect(
      rules
        .flatMap((rule) => rule.ports.map(({ port }) => port))
        .toSorted((left, right) => Number(left) - Number(right)),
    ).toEqual([53, 53, 443, 4318, 7233, 7371, 8080, 50_000]);
    // Every rule names its destinations.
    expect(rules.every((rule) => (rule.to ?? []).length > 0)).toBe(true);

    const talos = rules.find((rule) =>
      rule.ports.some(({ port }) => port === 50_000),
    );
    expect(talos?.to).toEqual([
      { ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } },
    ]);
    const https = rules.find((rule) =>
      rule.ports.some(({ port }) => port === 443),
    );
    expect(JSON.stringify(https?.to)).toContain('"except":["10.0.0.0/8"');
  });
});
