import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue } from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  dnsEgressRule,
  nsPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: see the wiki how-to "Add a hosted
 * service".
 */
export const TEST_ENGINE_ACTIVE = false;

export function createTestEngineDeployment(chart: Chart) {
  return new FirstPartyWebService(chart, "test-engine-web-service", {
    name: "test-engine",
    port: 7420,
    probes: { live: "/healthz", ready: "/healthz" },
    containers: () => ({
      server: {
        image: firstPartyImageRecipe("test-engine"),
        securityContext: restrictedContainer(1000),
        resources: {
          cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
          memory: { request: Size.mebibytes(128), limit: Size.mebibytes(512) },
        },
        envVariables: {
          // Bun writes runtime state under $HOME; the root filesystem is
          // read-only, so HOME points at the writable emptyDir.
          HOME: EnvValue.fromValue("/tmp"),
          HOST: EnvValue.fromValue("0.0.0.0"),
          PORT: EnvValue.fromValue("7420"),
          ENVIRONMENT: EnvValue.fromValue("production"),
          CHECKPOINT_DISABLE: EnvValue.fromValue("1"),
        },
      },
    }),
    serviceName: "test-engine",
    tailscale: {
      probePath: "/healthz",
      hosts: [
        {
          id: "test-engine-ingress",
          // A prepared service renders nothing, so the platform model cannot
          // declare its tailnet name yet. Activation declares "tests" in
          // platform-model.json and replaces this with tailnetService("tests").
          host: {
            host: "tests",
            namespace: "test-engine",
            exposure: "ingress",
          },
        },
      ],
    },
    policies: [
      {
        name: "test-engine-app-netpol",
        selects: "app",
        ingress: [
          {
            from: [nsPeer("tailscale"), nsPeer("prometheus")],
            ports: [tcp(7420)],
          },
        ],
        // Add an egress rule for each dependency the service calls.
        egress: [dnsEgressRule()],
      },
    ],
  });
}
