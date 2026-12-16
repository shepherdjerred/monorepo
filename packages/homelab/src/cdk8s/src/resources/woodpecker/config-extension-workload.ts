import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  Cpu,
  Deployment,
  DeploymentStrategy,
  EnvValue,
  PercentOrAbsolute,
  Probe,
  SeccompProfileType,
  Secret,
  Service,
} from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  DEFAULT_POD_DNS,
  setRevisionHistoryLimit,
  withCommonProps,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { WOODPECKER_PUBLIC_HOST } from "@shepherdjerred/homelab/cdk8s/src/misc/woodpecker.ts";
import {
  CONFIG_EXTENSION_APP_LABEL,
  CONFIG_EXTENSION_PORT,
} from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/config-extension.ts";
import {
  tcp,
  dnsEgressRule,
  externalHttpsEgressRule,
  flagsEgress,
  otlpEgress,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import {
  flagsEnv,
  otelEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";

/**
 * The service that generates every build's pipeline.
 *
 * Woodpecker calls this before any step exists, so nothing runs without it —
 * it is not an optional extra. It runs alongside `woodpecker-server` on the
 * control-plane node (`torvalds`) rather than `liskov`, so a CI worker outage
 * does not fail pipeline config resolution, and rolls out with surge-before-stop
 * so `/ciconfig` stays reachable throughout deployments.
 *
 * It holds a read-only Woodpecker API token (to resolve the last green commit
 * on the default branch) and nothing else. It never sees a step's credentials:
 * those are Kubernetes secret references it merely names.
 */
export function createWoodpeckerConfigExtension(chart: Chart): void {
  const serverSecretRef = Secret.fromSecretName(
    chart,
    "woodpecker-extension-secret-ref",
    "woodpecker-server-credentials",
  );
  const githubSecretRef = Secret.fromSecretName(
    chart,
    "woodpecker-extension-github-secret-ref",
    "woodpecker-extension-github-credentials",
  );

  const deployment = new Deployment(chart, "woodpecker-config-extension", {
    replicas: 1,
    strategy: DeploymentStrategy.rollingUpdate({
      maxSurge: PercentOrAbsolute.absolute(1),
      maxUnavailable: PercentOrAbsolute.absolute(0),
    }),
    dns: DEFAULT_POD_DNS,
    podMetadata: { labels: { app: CONFIG_EXTENSION_APP_LABEL } },
  });

  deployment.addContainer(
    withCommonProps({
      name: "woodpecker-config-extension",
      image: firstPartyImageRecipe("woodpecker-config-extension"),
      ports: [{ name: "http", number: CONFIG_EXTENSION_PORT }],
      envVariables: {
        ...flagsEnv({ deployment: "woodpecker/prod" }),
        ...otelEnv("woodpecker-config-extension"),
        BUGSINK_DSN: EnvValue.fromValue(
          "https://0713744a497b424e879ea7b88157323a@logging.sjer.red/45",
        ),
        CI_GATE_IMAGE: EnvValue.fromValue(
          firstPartyImageRecipe("woodpecker-config-extension"),
        ),
        WOODPECKER_URL: EnvValue.fromValue(WOODPECKER_PUBLIC_HOST),
        CI_REPO_SLUG: EnvValue.fromValue("shepherdjerred/monorepo"),
        WOODPECKER_API_TOKEN: EnvValue.fromSecretValue({
          secret: serverSecretRef,
          key: "WOODPECKER_API_TOKEN",
        }),
        GITHUB_APPROVAL_READ_TOKEN: EnvValue.fromSecretValue({
          secret: githubSecretRef,
          key: "GITHUB_DOWNLOAD_TOKEN",
        }),
        PORT: EnvValue.fromValue(CONFIG_EXTENSION_PORT.toString()),
      },
      liveness: Probe.fromHttpGet("/healthz", { port: CONFIG_EXTENSION_PORT }),
      readiness: Probe.fromHttpGet("/healthz", { port: CONFIG_EXTENSION_PORT }),
      securityContext: {
        seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
      },
      resources: {
        cpu: { request: Cpu.millis(50), limit: Cpu.millis(1000) },
        memory: { request: Size.mebibytes(128), limit: Size.mebibytes(512) },
      },
    }),
  );
  setRevisionHistoryLimit(deployment);

  new Service(chart, "woodpecker-config-extension-service", {
    selector: deployment,
    metadata: {
      name: CONFIG_EXTENSION_APP_LABEL,
      labels: { app: CONFIG_EXTENSION_APP_LABEL },
    },
    ports: [{ port: CONFIG_EXTENSION_PORT, name: "http" }],
  });

  new KubeNetworkPolicy(chart, "woodpecker-config-extension-netpol", {
    metadata: { name: "woodpecker-config-extension-netpol" },
    spec: {
      podSelector: { matchLabels: { app: CONFIG_EXTENSION_APP_LABEL } },
      policyTypes: ["Egress", "Ingress"],
      ingress: [
        {
          // Only the server calls it, and only in-cluster. The signature check
          // is the real authorization; this is defence in depth.
          from: [
            { podSelector: { matchLabels: { app: "woodpecker-server" } } },
          ],
          ports: [tcp(CONFIG_EXTENSION_PORT)],
        },
      ],
      egress: [
        flagsEgress(),
        otlpEgress(),
        dnsEgressRule(),
        // The server's own API (to resolve the last green commit) and
        // raw.githubusercontent.com (to read the committed image digests at
        // the commit being built). Both are HTTPS on the public internet;
        // GitHub's ranges change, so a CIDR list would silently rot.
        externalHttpsEgressRule(),
      ],
    },
  });
}
