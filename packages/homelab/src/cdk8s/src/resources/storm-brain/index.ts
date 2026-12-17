import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue, Secret } from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { llmGatewayEnvVars } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import {
  flagsEnv,
  otelEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  llmGatewayEgress,
  nsPeer,
  otlpEgress,
  tcp,
  flagsEgress,
  prometheusIngressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

/** The brain API The Storm game server calls. */
export const BRAIN_PORT = 3000;
const BRAIN_METRICS_PORT = 9090;

/** Internal-only: the Storm game server is the brain's one client. */
export function createStormBrainDeployment(chart: Chart) {
  const brainSecret = onePasswordSecret(
    chart,
    "storm-brain-1p",
    "storm-brain",
    { name: "storm-brain-secrets" },
  );
  const brainSecretRef = Secret.fromSecretName(
    chart,
    "storm-brain-secret-ref",
    brainSecret.name,
  );

  return new FirstPartyWebService(chart, "storm-brain-web-service", {
    name: "storm-brain",
    port: BRAIN_PORT,
    metricsPort: BRAIN_METRICS_PORT,
    probes: {
      live: "/livez",
      ready: "/readyz",
      startup: { failureThreshold: 30, periodSeconds: 2 },
    },
    revisionHistoryLimit: 5,
    containers: () => ({
      server: {
        image: firstPartyImageRecipe("storm-brain"),
        envVariables: {
          PORT: EnvValue.fromValue(String(BRAIN_PORT)),
          METRICS_PORT: EnvValue.fromValue(String(BRAIN_METRICS_PORT)),
          ENVIRONMENT: EnvValue.fromValue("production"),
          BUGSINK_DSN: EnvValue.fromValue(
            "https://2f83d0f9d435493a8e22bfcfbcb6db3f@logging.sjer.red/22",
          ),
          STORM_BRAIN_BEARER_TOKEN: EnvValue.fromSecretValue({
            secret: brainSecretRef,
            key: "STORM_BRAIN_BEARER_TOKEN",
          }),
          OPENAI_API_KEY: EnvValue.fromSecretValue({
            secret: brainSecretRef,
            key: "OPENAI_API_KEY",
          }),
          ...llmGatewayEnvVars(brainSecretRef, "storm-brain"),
          ...flagsEnv({ deployment: "storm/prod" }),
          ...otelEnv("storm-brain"),
        },
        securityContext: restrictedContainer(1000),
        resources: {
          cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
          memory: {
            request: Size.mebibytes(64),
            limit: Size.mebibytes(512),
          },
        },
      },
    }),
    policies: [
      {
        name: "storm-brain-netpol",
        selects: "app",
        ingress: [
          {
            // The Storm game server (minecraft-tsmc), the only brain client.
            from: [nsPeer("minecraft-tsmc")],
            ports: [tcp(BRAIN_PORT)],
          },
          prometheusIngressRule([BRAIN_PORT, BRAIN_METRICS_PORT]),
        ],
        egress: [
          dnsEgressRule(),
          // First-party Flags evaluation (flags.flags.svc.cluster.local:7361)
          flagsEgress(),
          otlpEgress(),
          llmGatewayEgress(),
          // External HTTPS (Bugsink / legacy direct fallback during cutover)
          externalHttpsEgressRule(),
        ],
      },
    ],
  });
}
