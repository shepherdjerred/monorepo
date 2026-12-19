import { describe, expect, test } from "vitest";
import { App, Chart } from "cdk8s";
import { z } from "zod";
import { RENOVATE_VERIFICATION_NAMESPACE } from "homelab/src/renovate-verification-policy.ts";
import { HOMELAB_CA_BUNDLE } from "@shepherdjerred/ops-model/kubernetes/homelab-ca.ts";
import {
  createClusterCertificateAuthority,
  HOMELAB_ACTIVE_ROOT_CA_GENERATION,
  HOMELAB_CLUSTER_ISSUER_NAME,
  HOMELAB_ISSUING_CA_SECRET,
  HOMELAB_PKI_LIFETIMES,
  HOMELAB_PKI_TIER_LABEL,
  HOMELAB_ROOT_CA_GENERATIONS,
  homelabRootCaName,
} from "./cluster-pki.ts";

// A rendered PKI object: every one of them has a spec.
const PkiObjectSchema = z.looseObject({
  kind: z.string(),
  spec: z.looseObject({}),
  metadata: z.looseObject({
    labels: z.record(z.string(), z.string()).optional(),
    name: z.string(),
    namespace: z.string().optional(),
  }),
});

function render() {
  const app = new App();
  const chart = new Chart(app, "pki", { namespace: "argocd" });
  createClusterCertificateAuthority(chart);
  const manifests = z.array(PkiObjectSchema).parse(chart.toJson());
  return (kind: string, name: string) => {
    const found = manifests.find(
      (manifest) => manifest.kind === kind && manifest.metadata.name === name,
    );
    if (found === undefined) throw new Error(`${kind} ${name} not rendered`);
    return found;
  };
}

function hours(duration: string): number {
  const match = /^(\d+)h$/u.exec(duration);
  if (match?.[1] === undefined) throw new Error(`not hours: ${duration}`);
  return Number(match[1]);
}

describe("cluster PKI", () => {
  test("a leaf issued just before the intermediate rotates expires before it", () => {
    expect(hours(HOMELAB_PKI_LIFETIMES.leaf.duration)).toBeLessThan(
      hours(HOMELAB_PKI_LIFETIMES.issuing.renewBefore),
    );
    expect(hours(HOMELAB_PKI_LIFETIMES.issuing.duration)).toBeLessThan(
      hours(HOMELAB_PKI_LIFETIMES.root.duration),
    );
  });

  test("generation ids are unique and the active one is listed", () => {
    const ids = HOMELAB_ROOT_CA_GENERATIONS.map((generation) => generation.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(HOMELAB_ACTIVE_ROOT_CA_GENERATION);
  });

  test("each root keeps its key and backs a cluster-scoped root issuer", () => {
    const find = render();
    for (const generation of HOMELAB_ROOT_CA_GENERATIONS) {
      const name = homelabRootCaName(generation);
      const root = find("Certificate", name);
      expect(root.metadata.labels?.[HOMELAB_PKI_TIER_LABEL]).toBe("root");
      expect(root.spec).toMatchObject({
        isCA: true,
        duration: HOMELAB_PKI_LIFETIMES.root.duration,
        issuerRef: { name: "cert-manager-self-signed", kind: "Issuer" },
        privateKey: { rotationPolicy: "Never" },
      });
      const issuer = find("ClusterIssuer", name);
      expect(issuer.metadata.namespace).toBeUndefined();
      expect(issuer.spec).toEqual({ ca: { secretName: name } });
    }
  });

  test("the issuing intermediate rotates its key under the active root", () => {
    const find = render();
    const issuing = find("Certificate", HOMELAB_ISSUING_CA_SECRET);
    expect(issuing.metadata.labels?.[HOMELAB_PKI_TIER_LABEL]).toBe("issuing");
    expect(issuing.spec).toMatchObject({
      isCA: true,
      duration: HOMELAB_PKI_LIFETIMES.issuing.duration,
      renewBefore: HOMELAB_PKI_LIFETIMES.issuing.renewBefore,
      issuerRef: {
        name: `homelab-root-ca-${HOMELAB_ACTIVE_ROOT_CA_GENERATION}`,
        kind: "ClusterIssuer",
      },
      privateKey: { rotationPolicy: "Always" },
    });
    const issuer = find("ClusterIssuer", HOMELAB_CLUSTER_ISSUER_NAME);
    expect(issuer.metadata.namespace).toBeUndefined();
    // Every leaf is signed by the intermediate, never directly by a root.
    expect(issuer.spec).toEqual({
      ca: { secretName: HOMELAB_ISSUING_CA_SECRET },
    });
  });

  test("the bundle trusts every generation root and the legacy anchors", () => {
    const find = render();
    const bundle = find("Bundle", HOMELAB_CA_BUNDLE);
    expect(bundle.metadata.namespace).toBeUndefined();
    const spec = z
      .object({
        sources: z.array(
          z.union([
            z.object({
              secret: z.object({ name: z.string(), key: z.string() }),
            }),
            z.object({ inLine: z.string() }),
          ]),
        ),
        target: z.object({
          configMap: z.object({ key: z.literal("ca.crt") }),
          namespaceSelector: z.object({
            matchExpressions: z.array(
              z.object({
                key: z.string(),
                operator: z.string(),
                values: z.array(z.string()),
              }),
            ),
          }),
        }),
      })
      .parse(bundle.spec);
    expect(spec.target.namespaceSelector.matchExpressions).toEqual([
      {
        key: "kubernetes.io/metadata.name",
        operator: "NotIn",
        values: [RENOVATE_VERIFICATION_NAMESPACE],
      },
    ]);
    const secrets = spec.sources.flatMap((source) =>
      "secret" in source ? [source.secret] : [],
    );
    expect(secrets).toEqual([
      { name: "homelab-cluster-ca", key: "tls.crt" },
      ...HOMELAB_ROOT_CA_GENERATIONS.map((generation) => ({
        name: homelabRootCaName(generation),
        key: "tls.crt",
      })),
    ]);
    const inline = spec.sources.flatMap((source) =>
      "inLine" in source ? [source.inLine] : [],
    );
    expect(inline).toHaveLength(1);
    expect(inline[0]).toMatch(
      /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n$/u,
    );
  });

  test("Argo CD can hot-load the homelab leaf for both origin hostnames", () => {
    const leaf = render()("Certificate", "argocd-server-tls");
    expect(leaf.metadata.namespace).toBe("argocd");
    expect(leaf.spec).toMatchObject({
      secretName: "argocd-server-tls",
      dnsNames: [
        "argocd-server.argocd.svc",
        "argocd-server.argocd.svc.cluster.local",
      ],
      issuerRef: { name: HOMELAB_CLUSTER_ISSUER_NAME, kind: "ClusterIssuer" },
      secretTemplate: { labels: { "app.kubernetes.io/part-of": "argocd" } },
    });
  });
});
