import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createFinanceChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/finance/index.ts";
import { expectActivationMarkerOnly } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/prepared-chart-assertions.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({ name: z.string() }).optional(),
});

beforeEach(resetProbeRegistry);

test("a prepared service renders only its activation marker", () => {
  expectActivationMarkerOnly(createFinanceChart(new App(), false).toJson());
});

test("an activated finance chart renders web/Postgres/Ingress/Finances-Automation", () => {
  const manifests = z
    .array(Manifest)
    .parse(createFinanceChart(new App()).toJson());
  const kinds = manifests.map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
      "postgresql",
      "OnePasswordItem",
    ]),
  );

  // Web UI Deployment renders with Finances-Automation credentials wired into env
  const financeDeployment = manifests.find(
    (manifest) =>
      manifest.kind === "Deployment" && manifest.metadata?.name === "finance",
  );
  expect(financeDeployment).toMatchObject({
    kind: "Deployment",
    spec: {
      template: {
        spec: {
          containers: expect.arrayContaining([
            expect.objectContaining({
              env: expect.arrayContaining([
                {
                  name: "WALLETFEED_HMAC_SECRET",
                  valueFrom: {
                    secretKeyRef: {
                      name: "finance-credentials",
                      key: "WALLETFEED_HMAC_SECRET",
                    },
                  },
                },
                {
                  name: "FINANCE_INTERNAL_TOKEN",
                  valueFrom: {
                    secretKeyRef: {
                      name: "finance-credentials",
                      key: "FINANCE_INTERNAL_TOKEN",
                    },
                  },
                },
                {
                  name: "SIMPLEFIN_ACCESS_URL",
                  valueFrom: {
                    secretKeyRef: {
                      name: "finance-credentials",
                      key: "SIMPLEFIN_ACCESS_URL",
                    },
                  },
                },
                {
                  name: "SNAPTRADE_CLIENT_ID",
                  valueFrom: {
                    secretKeyRef: {
                      name: "finance-credentials",
                      key: "SNAPTRADE_CLIENT_ID",
                    },
                  },
                },
                {
                  name: "SNAPTRADE_CONSUMER_KEY",
                  valueFrom: {
                    secretKeyRef: {
                      name: "finance-credentials",
                      key: "SNAPTRADE_CONSUMER_KEY",
                    },
                  },
                },
              ]),
            }),
          ]),
        },
      },
    },
  });

  // External HTTPS egress is allowed for SimpleFIN and SnapTrade
  const appNetpol = manifests.find(
    (manifest) =>
      manifest.kind === "NetworkPolicy" &&
      manifest.metadata?.name === "finance-app-netpol",
  );
  expect(appNetpol).toMatchObject({
    kind: "NetworkPolicy",
    spec: {
      egress: expect.arrayContaining([
        expect.objectContaining({
          ports: [{ protocol: "TCP", port: 443 }],
        }),
      ]),
    },
  });

  // The bank credentials and the model key come from separate vaults.
  const opItems = manifests.filter(
    (manifest) => manifest.kind === "OnePasswordItem",
  );
  expect(opItems).toHaveLength(2);
  expect(
    opItems.find((item) => item.metadata?.name === "finance-credentials"),
  ).toMatchObject({
    spec: {
      itemPath: expect.stringContaining("/items/Finances-Automation"),
    },
  });
  expect(financeDeployment).toHaveProperty(
    "spec.template.spec.containers.0.env",
    expect.arrayContaining([
      expect.objectContaining({ name: "LLM_GATEWAY_API_KEY" }),
      expect.objectContaining({ name: "LLM_GATEWAY_URL" }),
    ]),
  );
});
