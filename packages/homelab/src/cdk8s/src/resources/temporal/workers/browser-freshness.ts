import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { BROWSER_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  BROWSER_VAULT_ITEM,
  isBrowserActive,
} from "@shepherdjerred/homelab/cdk8s/src/resources/browser/index.ts";

/**
 * Lets the infra worker's weekly browser freshness Activity run the cluster
 * browser's doctor: the endpoint, its scoped token, and the egress rule. The
 * matching ingress rule is in `resources/browser`.
 */
export function createBrowserFreshnessAccess(
  chart: Chart,
): Record<string, EnvValue> {
  if (!isBrowserActive()) return {};
  new KubeNetworkPolicy(chart, "temporal-worker-browser-netpol", {
    metadata: { name: "temporal-worker-browser-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "infra-worker" } },
      policyTypes: ["Egress"],
      egress: [
        { to: [BROWSER_ENDPOINT.peer()], ports: [BROWSER_ENDPOINT.tcp()] },
      ],
    },
  });
  const item = onePasswordSecret(
    chart,
    "temporal-infra-browser-1p",
    BROWSER_VAULT_ITEM,
    { name: "temporal-infra-browser-token" },
  );
  return {
    BROWSER_INTERNAL_URL: EnvValue.fromValue(BROWSER_ENDPOINT.url),
    BROWSER_TOKEN_TEMPORAL: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "temporal-infra-browser-secret",
        item.name,
      ),
      key: "BROWSER_TOKEN_TEMPORAL",
    }),
  };
}
