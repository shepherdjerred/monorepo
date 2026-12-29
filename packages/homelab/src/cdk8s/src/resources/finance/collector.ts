import type { Chart } from "cdk8s";
import { Duration, Size } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  PercentOrAbsolute,
  Probe,
  Secret,
  ServiceAccount,
  Volume,
} from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { FirstPartyWorker } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/worker.ts";
import {
  blackboxProbeIngressRule,
  dnsEgressRule,
  externalHttpsEgressRule,
  prometheusIngressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { FINANCE_ENDPOINT } from "./index.ts";

export const FINANCE_COLLECTOR_ACTIVE = false;
export const FINANCE_COLLECTOR_APP = "finance-collector";
export const FINANCE_COLLECTOR_HEALTH_PORT = 7497;
export const FINANCE_COLLECTOR_SECRET_ITEM = "Finances-Automation";
export const FINANCE_COLLECTOR_SECRET_NAME = "finance-collector-credentials";

/**
 * Isolated `finance-collector` worker Deployment + dedicated ServiceAccount +
 * strict egress NetworkPolicy, built with `FirstPartyWorker`.
 *
 * Security boundary:
 * - Dedicated ServiceAccount (`finance-collector`) with `automountToken: false`,
 *   isolated from shared `@shepherdjerred/browser` and general homelab vaults.
 * - Mounts ONLY the dedicated `Finances-Automation` 1Password secret reference
 *   (never general homelab secrets, never `Mailbox-Automation`).
 * - Strict egress NetworkPolicy permitting only:
 *   1. Cluster DNS (UDP/TCP 53)
 *   2. Internal `finance` service (`finance.finance.svc.cluster.local:7495`)
 *   3. Public HTTPS (TCP 443, excluding RFC 1918 & Tailscale CGNAT) for
 *      financial institution APIs.
 * - Zero ingress except cluster metrics/health probes on port 7497.
 */
export function createFinanceCollector(chart: Chart) {
  const serviceAccount = new ServiceAccount(
    chart,
    "finance-collector-service-account",
    {
      metadata: { name: FINANCE_COLLECTOR_APP },
      automountToken: false,
    },
  );

  const credentialsItem = onePasswordSecret(
    chart,
    FINANCE_COLLECTOR_SECRET_NAME,
    FINANCE_COLLECTOR_SECRET_ITEM,
    { name: FINANCE_COLLECTOR_SECRET_NAME },
  );

  const credentialsVolume = Volume.fromSecret(
    chart,
    "finance-collector-credentials-volume",
    Secret.fromSecretName(
      chart,
      "finance-collector-credentials-secret",
      credentialsItem.name,
    ),
    { defaultMode: 0o400 },
  );

  const tmpVolume = Volume.fromEmptyDir(chart, "finance-collector-tmp", "tmp", {
    sizeLimit: Size.mebibytes(128),
  });

  const worker = new FirstPartyWorker(chart, "finance-collector-worker", {
    name: FINANCE_COLLECTOR_APP,
    deployment: {
      replicas: 1,
      metadata: {
        name: FINANCE_COLLECTOR_APP,
        labels: { app: FINANCE_COLLECTOR_APP },
      },
      podMetadata: {
        labels: { app: FINANCE_COLLECTOR_APP },
      },
      strategy: DeploymentStrategy.rollingUpdate({
        maxSurge: PercentOrAbsolute.absolute(1),
        maxUnavailable: PercentOrAbsolute.absolute(0),
      }),
      serviceAccount,
      automountServiceAccountToken: false,
      volumes: [credentialsVolume, tmpVolume],
    },
    containers: () => ({
      main: {
        name: FINANCE_COLLECTOR_APP,
        image: firstPartyImageRecipe("finance"),
        securityContext: restrictedContainer(1000),
        ports: [
          {
            name: "health",
            number: FINANCE_COLLECTOR_HEALTH_PORT,
          },
        ],
        resources: {
          cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
          memory: {
            request: Size.mebibytes(128),
            limit: Size.mebibytes(512),
          },
        },
        liveness: Probe.fromHttpGet("/healthz", {
          port: FINANCE_COLLECTOR_HEALTH_PORT,
          initialDelaySeconds: Duration.seconds(15),
          periodSeconds: Duration.seconds(30),
        }),
        readiness: Probe.fromHttpGet("/readyz", {
          port: FINANCE_COLLECTOR_HEALTH_PORT,
          initialDelaySeconds: Duration.seconds(5),
          periodSeconds: Duration.seconds(10),
        }),
        volumeMounts: [
          {
            volume: credentialsVolume,
            path: "/run/secrets/finance-collector",
            readOnly: true,
          },
          {
            volume: tmpVolume,
            path: "/tmp",
          },
        ],
        envVariables: {
          ENVIRONMENT: EnvValue.fromValue("production"),
          FINANCE_ROLE: EnvValue.fromValue("collector"),
          FINANCE_API_URL: EnvValue.fromValue(FINANCE_ENDPOINT.url),
          FINANCE_SECRETS_DIR: EnvValue.fromValue(
            "/run/secrets/finance-collector",
          ),
          HEALTH_PORT: EnvValue.fromValue(
            String(FINANCE_COLLECTOR_HEALTH_PORT),
          ),
        },
      },
    }),
    policies: [
      {
        name: "finance-collector-netpol",
        selects: "app",
        // Zero ingress except cluster metrics/health probes.
        ingress: [
          prometheusIngressRule([FINANCE_COLLECTOR_HEALTH_PORT]),
          blackboxProbeIngressRule(FINANCE_COLLECTOR_HEALTH_PORT),
        ],
        egress: [
          // 1. Cluster DNS (UDP/TCP 53)
          dnsEgressRule(),
          // 2. Internal finance service only (port 7495)
          {
            to: [FINANCE_ENDPOINT.peer()],
            ports: [FINANCE_ENDPOINT.tcp()],
          },
          // 3. External HTTPS (443) to public internet only (RFC 1918 & tailnet excluded).
          //    Future Cilium CiliumNetworkPolicy `toFQDNs` allowlist:
          //    - SimpleFIN:            beta-bridge.simplefin.org
          //    - SnapTrade:            api.snaptrade.com
          //    - Teller:               api.teller.io
          //    - Robinhood / Nummus:   api.robinhood.com, nummus.robinhood.com
          //    - Costco GraphQL:       ecom-api.costco.com, www.costco.com
          //    - Fidelity NetBenefits: nb.fidelity.com, digital.fidelity.com
          //    - Yahoo Finance EOD:    query1.finance.yahoo.com, query2.finance.yahoo.com
          externalHttpsEgressRule(),
        ],
      },
    ],
  });

  return {
    serviceAccount,
    credentialsItem,
    worker,
  };
}
