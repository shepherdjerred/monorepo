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

test("an activated finance chart renders web/Postgres/Ingress/Finances-Automation without finance-collector", () => {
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
              ]),
            }),
          ]),
        },
      },
    },
  });

  // External HTTPS egress is allowed for SimpleFIN sync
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

  // finance-collector does not render while inactive
  expect(
    manifests.find(
      (manifest) =>
        manifest.kind === "Deployment" &&
        manifest.metadata?.name === "finance-collector",
    ),
  ).toBeUndefined();
  expect(
    manifests.find(
      (manifest) =>
        manifest.kind === "ServiceAccount" &&
        manifest.metadata?.name === "finance-collector",
    ),
  ).toBeUndefined();

  // Only finance-credentials Finances-Automation 1Password item renders
  const opItems = manifests.filter(
    (manifest) => manifest.kind === "OnePasswordItem",
  );
  expect(opItems).toHaveLength(1);
  expect(opItems[0]).toMatchObject({
    metadata: { name: "finance-credentials" },
    spec: {
      itemPath: expect.stringContaining("/items/Finances-Automation"),
    },
  });
});

test("an activated service with collector enabled renders its workload and isolated finance-collector", () => {
  const manifests = z
    .array(Manifest)
    .parse(createFinanceChart(new App(), true, true).toJson());
  const kinds = manifests.map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
      "ServiceAccount",
      "OnePasswordItem",
    ]),
  );

  // Dedicated finance-collector ServiceAccount with automountServiceAccountToken disabled
  const collectorSa = manifests.find(
    (manifest) =>
      manifest.kind === "ServiceAccount" &&
      manifest.metadata?.name === "finance-collector",
  );
  expect(collectorSa).toMatchObject({
    kind: "ServiceAccount",
    automountServiceAccountToken: false,
  });

  // Dedicated Finances-Automation 1Password items (and never Mailbox-Automation)
  const opItems = manifests.filter(
    (manifest) => manifest.kind === "OnePasswordItem",
  );
  expect(opItems).toHaveLength(2);
  expect(opItems).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        metadata: expect.objectContaining({ name: "finance-credentials" }),
        spec: {
          itemPath: expect.stringContaining("/items/Finances-Automation"),
        },
      }),
      expect.objectContaining({
        metadata: expect.objectContaining({
          name: "finance-collector-credentials",
        }),
        spec: {
          itemPath: expect.stringContaining("/items/Finances-Automation"),
        },
      }),
    ]),
  );

  // Isolated finance-collector Deployment
  const collectorDeployment = manifests.find(
    (manifest) =>
      manifest.kind === "Deployment" &&
      manifest.metadata?.name === "finance-collector",
  );
  expect(collectorDeployment).toMatchObject({
    kind: "Deployment",
    spec: {
      template: {
        spec: {
          serviceAccountName: "finance-collector",
          automountServiceAccountToken: false,
        },
      },
    },
  });

  // Strict ingress + egress NetworkPolicy for finance-collector
  const collectorNetpol = manifests.find(
    (manifest) =>
      manifest.kind === "NetworkPolicy" &&
      manifest.metadata?.name === "finance-collector-netpol",
  );
  expect(collectorNetpol).toMatchObject({
    kind: "NetworkPolicy",
    spec: {
      podSelector: { matchLabels: { app: "finance-collector" } },
      policyTypes: ["Ingress", "Egress"],
    },
  });
});
