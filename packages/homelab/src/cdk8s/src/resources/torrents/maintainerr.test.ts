import { App } from "cdk8s";
import { beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { createMediaChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/media/media.ts";
import {
  fleetOf,
  type Fleet,
} from "@shepherdjerred/homelab/cdk8s/src/fleet-policy/fleet.ts";
import {
  podsLabelled,
  podsOf,
  policiesAllow,
  policiesSelecting,
  type Pods,
} from "@shepherdjerred/homelab/cdk8s/src/fleet-policy/network-reachability.ts";
import {
  blackboxExporterPods,
  probePortsNotAdmitted,
  tailscaleProxyPods,
} from "@shepherdjerred/homelab/cdk8s/src/fleet-policy/probe-admission.ts";
import {
  getRegisteredBackendProbes,
  resetProbeRegistry,
} from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import { SynthesizedObjectSchema } from "@shepherdjerred/homelab/cdk8s/src/testing/synthesized-charts.ts";
import { createServiceProbesChart } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/service-probes-chart.ts";
import { MAINTAINERR_GATEWAY_CONFIG } from "./maintainerr.ts";

const serviceName = "media-maintainerr-service";
const ingressName = "media-maintainerr-tailscale-ingress-ingress";
const app = new App();
let fleet: Fleet;

beforeAll(async () => {
  resetProbeRegistry();
  await createMediaChart(app);
  createServiceProbesChart(app);
  app.synthYaml();
  fleet = fleetOf(
    app.charts.flatMap((chart) =>
      z.array(SynthesizedObjectSchema).parse(chart.toJson()),
    ),
    getRegisteredBackendProbes().filter(
      (probe) => probe.serviceName === serviceName,
    ),
  );
});

test("the Ingress reaches the operator gateway and the independent probe cannot forward requests", () => {
  expect(
    fleet.objects.find((object) => object.metadata.name === ingressName)?.spec,
  ).toMatchObject({
    defaultBackend: { service: { name: serviceName, port: { number: 6247 } } },
  });
  expect(
    fleet.objects
      .filter((object) => object.kind === "Probe")
      .map((object) => object.spec),
  ).toContainEqual(
    expect.objectContaining({
      targets: {
        staticConfig: {
          labels: {
            namespace: "media",
            path: "internal",
            service: serviceName,
          },
          static: [
            `http://${serviceName}.media.svc.cluster.local:6248/healthz`,
          ],
        },
      },
    }),
  );
  expect(fleet.backendProbes).toHaveLength(1);
  expect(probePortsNotAdmitted(fleet)).toEqual([]);
  expect(
    fleet.objects.find(
      (object) =>
        object.metadata.name === "media-maintainerr" &&
        object.kind === "Deployment",
    )?.spec,
  ).toMatchObject({
    template: {
      spec: {
        containers: [
          { readinessProbe: { httpGet: { path: "/", port: 6246 } } },
          {
            name: "authenticated-gateway",
            command: ["/bin/sh", "-c"],
            args: [
              expect.stringContaining("exec caddy run --config /tmp/Caddyfile"),
            ],
            env: expect.arrayContaining([
              {
                name: "OPERATOR_LOGIN",
                value: expect.stringMatching(/^[^@]+@[^@]+$/u),
              },
              { name: "CADDY_CONFIG", value: MAINTAINERR_GATEWAY_CONFIG },
            ]),
            readinessProbe: { httpGet: { path: "/healthz", port: 6248 } },
          },
        ],
      },
    },
  });
  expect(MAINTAINERR_GATEWAY_CONFIG).toContain(
    '@operator header Tailscale-User-Login "{$OPERATOR_LOGIN}"',
  );
  expect(MAINTAINERR_GATEWAY_CONFIG).toContain(
    "handle @operator {\n    reverse_proxy 127.0.0.1:6246",
  );
  expect(MAINTAINERR_GATEWAY_CONFIG).toContain('respond "Forbidden" 403');
  expect(MAINTAINERR_GATEWAY_CONFIG.match(/reverse_proxy/gu)).toHaveLength(1);
});

test("effective ingress keeps worker, identity proxy and health checks on mutually isolated ports", () => {
  const workload = fleet.workloads.find(
    (entry) => entry.key === "media/media-maintainerr",
  );
  if (workload === undefined) throw new Error("Missing Maintainerr workload");
  const destination = podsOf(workload);
  const policies = policiesSelecting(fleet, "Ingress", destination);
  expect(policies).toHaveLength(1);
  function admitted(peer: Pods) {
    return [6246, 6247, 6248].filter((port) =>
      policiesAllow(policies, "Ingress", {
        destination,
        peer,
        port: { protocol: "TCP", port, endPort: undefined },
      }),
    );
  }
  expect(admitted(tailscaleProxyPods("media", ingressName))).toEqual([6247]);
  expect(admitted(blackboxExporterPods())).toEqual([6248]);
  expect(
    admitted(podsLabelled("media", { component: "media-network" })),
  ).toEqual([6246]);
  for (const other of [
    podsLabelled("media"),
    podsLabelled("media", { component: "media-files" }),
    podsLabelled("other", { component: "media-network" }),
    podsLabelled("prometheus"),
    tailscaleProxyPods("media", "unrelated"),
    tailscaleProxyPods("other", ingressName),
  ])
    expect(admitted(other)).toEqual([]);
});
