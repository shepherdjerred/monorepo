import { beforeAll, describe, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createBrowserChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/browser/index.ts";
import { createMediaAppChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/media/media-app.ts";
import { createMediaChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/media/media.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({ name: z.string() }),
});
const Labels = z.record(z.string(), z.string());
const Deployment = z.object({
  spec: z.object({
    template: z.object({
      metadata: z.object({ labels: Labels }),
      spec: z.object({
        containers: z.array(
          z.object({ env: z.array(z.unknown()).default([]) }),
        ),
      }),
    }),
  }),
});
const NetworkPolicy = z.object({
  spec: z.object({
    ingress: z
      .array(
        z.object({
          from: z
            .array(
              z.object({
                namespaceSelector: z
                  .object({ matchLabels: Labels.optional() })
                  .optional(),
                podSelector: z
                  .object({ matchLabels: Labels.optional() })
                  .optional(),
              }),
            )
            .optional(),
          ports: z.array(z.unknown()).optional(),
        }),
      )
      .default([]),
    egress: z
      .array(
        z.object({
          to: z.array(z.unknown()).optional(),
          ports: z.array(z.unknown()).optional(),
        }),
      )
      .default([]),
  }),
});

type Resource = z.infer<typeof Manifest>;

const BROWSER_PORT = { port: 7490, protocol: "TCP" };
const BROWSER_NAMESPACE = {
  namespaceSelector: {
    matchLabels: { "kubernetes.io/metadata.name": "browser" },
  },
};

let media: Resource[] = [];
let browser: Resource[] = [];

// Whole-app charts are slow to build, so they are built once, in the hook.
beforeAll(async () => {
  resetProbeRegistry();
  const app = new App();
  await createMediaChart(app);
  createMediaAppChart(app, "docker.io/shepherdjerred/media:delivery-recipe");
  media = app.charts.flatMap((chart) =>
    z.array(Manifest).parse(chart.toJson()),
  );
  resetProbeRegistry();
  browser = z
    .array(Manifest)
    .parse(createBrowserChart(new App(), true).toJson());
}, 120_000);

function find(from: readonly Resource[], kind: string, name: string): Resource {
  const found = from.find(
    (entry) => entry.kind === kind && entry.metadata.name === name,
  );
  if (found === undefined) throw new Error(`${kind}/${name} is missing`);
  return found;
}

const CONSUMERS = [
  {
    deployment: "media-bazarr",
    policy: "bazarr-egress-netpol",
    env: [
      {
        name: "SUBHD_BROWSER_URL",
        value: "http://browser.browser.svc.cluster.local:7490",
      },
      { name: "SUBHD_BROWSER_PROFILE", value: "subhd" },
      {
        name: "SUBHD_BROWSER_TOKEN",
        valueFrom: {
          secretKeyRef: {
            name: "bazarr-browser-token",
            key: "BROWSER_TOKEN_BAZARR",
          },
        },
      },
    ],
  },
  {
    deployment: "media-streambot",
    policy: "streambot-egress-policy",
    env: [
      {
        name: "BROWSER_URL",
        value: "http://browser.browser.svc.cluster.local:7490",
      },
      {
        name: "BROWSER_TOKEN_STREAMBOT",
        valueFrom: {
          secretKeyRef: {
            name: "streambot-browser-token",
            key: "BROWSER_TOKEN_STREAMBOT",
          },
        },
      },
    ],
  },
  // Media keeps its browser address and token in its own encrypted settings.
  {
    deployment: "media-media-network",
    policy: "media-media-network-netpol",
    env: [],
  },
] as const;

describe.each(CONSUMERS)(
  "browser service consumer $deployment",
  ({ deployment, policy, env }) => {
    test("has only the browser service's bootstrap", () => {
      const container = Deployment.parse(find(media, "Deployment", deployment))
        .spec.template.spec.containers[0];
      expect(container?.env).toEqual(expect.arrayContaining([...env]));
    });

    test("may reach the browser service, which admits its real pod labels", () => {
      const { egress } = NetworkPolicy.parse(
        find(media, "NetworkPolicy", policy),
      ).spec;
      expect(egress).toContainEqual({
        to: [BROWSER_NAMESPACE],
        ports: [BROWSER_PORT],
      });

      const { labels } = Deployment.parse(find(media, "Deployment", deployment))
        .spec.template.metadata;
      const peers = NetworkPolicy.parse(
        find(browser, "NetworkPolicy", "browser-app-netpol"),
      ).spec.ingress.flatMap((rule) => rule.from ?? []);
      const admitted = peers.filter((peer) => {
        const selector = peer.podSelector?.matchLabels;
        return (
          peer.namespaceSelector?.matchLabels?.[
            "kubernetes.io/metadata.name"
          ] === "media" &&
          selector !== undefined &&
          Object.entries(selector).every(
            ([key, value]) => labels[key] === value,
          )
        );
      });
      expect(admitted).toHaveLength(1);
    });
  },
);

test("no media workload keeps an address or credential for PinchTab", () => {
  // The unused egress rules stay until the PinchTab chart drops its ingress.
  const workloads = media.filter(
    (entry) => entry.kind !== "ConfigMap" && entry.kind !== "NetworkPolicy",
  );
  expect(workloads.length).toBeGreaterThan(0);
  expect(JSON.stringify(workloads)).not.toMatch(/pinchtab|9867/iu);
});
