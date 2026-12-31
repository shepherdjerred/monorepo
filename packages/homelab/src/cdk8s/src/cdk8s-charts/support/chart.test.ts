import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createSupportChart } from "./index.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import { vaultItemPath } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

const Manifest = z.looseObject({ kind: z.string() });

beforeEach(resetProbeRegistry);

test("a prepared service renders only its activation marker", () => {
  expect(createSupportChart(new App(), false).toJson()).toEqual([
    expect.objectContaining({ kind: "ConfigMap", data: { active: "false" } }),
  ]);
});

test("an activated service renders its workload", () => {
  const kinds = z
    .array(Manifest)
    .parse(createSupportChart(new App(), true).toJson())
    .map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
      "TunnelBinding",
    ]),
  );
});

test("projects separate production survival passwords into Support", () => {
  const resources = createSupportChart(new App(), true).toJson();
  const item = z.object({
    kind: z.literal("OnePasswordItem"),
    metadata: z.object({ name: z.string(), namespace: z.literal("support") }),
    spec: z.object({ itemPath: z.string() }),
  });
  const expected = [
    {
      name: "SUPPORT_TSMC_SURVIVAL_PROD_INTAKE_TOKEN",
      itemId: "vcl44qdpnx5h7ovfxr7utg5hcq",
    },
    {
      name: "SUPPORT_TSMC_SURVIVAL_PROD_IMPORT_TOKEN",
      itemId: "c5xuaumjzjehkydup7w6ybe5c4",
    },
    {
      name: "SUPPORT_TSMC_SURVIVAL_PROD_ERASE_TOKEN",
      itemId: "k22yhy5meaog23bjbx6uq5kaci",
    },
    {
      name: "SUPPORT_TSMC_SURVIVAL_PROD_STAFF_TOKEN",
      itemId: "oe5ttm5hvywcejeo7crqimfahi",
    },
  ];
  const items = resources.flatMap((resource) => {
    const parsed = item.safeParse(resource);
    return parsed.success ? [parsed.data] : [];
  });
  const env = expected.map(({ name, itemId }) => {
    const matches = items.filter(
      ({ spec }) => spec.itemPath === vaultItemPath(itemId),
    );
    expect(matches).toHaveLength(1);
    return {
      name,
      valueFrom: {
        secretKeyRef: { name: matches[0]?.metadata.name, key: "password" },
      },
    };
  });

  expect(resources).toContainEqual(
    expect.objectContaining({
      kind: "Deployment",
      metadata: expect.objectContaining({
        name: "support",
        namespace: "support",
      }),
      spec: expect.objectContaining({
        template: expect.objectContaining({
          spec: expect.objectContaining({
            containers: expect.arrayContaining([
              expect.objectContaining({ env: expect.arrayContaining(env) }),
            ]),
          }),
        }),
      }),
    }),
  );
});

test("routes the Better Skill Capped feedback hostname to Support", () => {
  expect(createSupportChart(new App(), true).toJson()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "Service",
        metadata: expect.objectContaining({ name: "support-bsk-feedback" }),
        spec: expect.objectContaining({
          ports: [expect.objectContaining({ port: 7491 })],
        }),
      }),
      expect.objectContaining({
        kind: "TunnelBinding",
        subjects: [
          expect.objectContaining({
            kind: "Service",
            name: "support-bsk-feedback",
            spec: expect.objectContaining({
              fqdn: "support.better-skill-capped.com",
            }),
          }),
        ],
      }),
      expect.objectContaining({
        kind: "NetworkPolicy",
        metadata: expect.objectContaining({ name: "support-app-netpol" }),
        spec: expect.objectContaining({
          ingress: expect.arrayContaining([
            {
              from: [
                {
                  namespaceSelector: {
                    matchLabels: {
                      "kubernetes.io/metadata.name":
                        "cloudflare-operator-system",
                    },
                  },
                },
              ],
              ports: [{ port: 7491, protocol: "TCP" }],
            },
          ]),
        }),
      }),
    ]),
  );
});

test("Support admits only the Paper workload from the Minecraft namespace", () => {
  expect(createSupportChart(new App(), true).toJson()).toContainEqual(
    expect.objectContaining({
      kind: "NetworkPolicy",
      metadata: expect.objectContaining({ name: "support-app-netpol" }),
      spec: expect.objectContaining({
        ingress: expect.arrayContaining([
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "minecraft-tsmc",
                  },
                },
                podSelector: {
                  matchLabels: {
                    "app.kubernetes.io/instance": "minecraft-tsmc",
                    "app.kubernetes.io/name": "minecraft",
                  },
                },
              },
            ],
            ports: [{ port: 7486, protocol: "TCP" }],
          },
        ]),
      }),
    }),
  );
});

test("gives Support a read-only image checkout and its dedicated Gateway credential", () => {
  const resources = z
    .array(Manifest)
    .parse(createSupportChart(new App(), true).toJson());
  expect(resources.find(({ kind }) => kind === "Deployment")).toMatchObject({
    spec: {
      template: {
        spec: {
          containers: [
            {
              securityContext: { readOnlyRootFilesystem: true },
              env: expect.arrayContaining([
                {
                  name: "SUPPORT_CODE_CHECKOUT_DIR",
                  value: "/opt/support-code",
                },
                { name: "LLM_GATEWAY_CALLER", value: "support-drafting" },
                {
                  name: "LLM_GATEWAY_API_KEY",
                  valueFrom: {
                    secretKeyRef: {
                      name: "support-drafting-llm-gateway",
                      key: "LLM_GATEWAY_API_KEY",
                    },
                  },
                },
              ]),
            },
          ],
        },
      },
    },
  });
});
