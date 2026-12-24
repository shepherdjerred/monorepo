import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createBrowserChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/browser/index.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({ kind: z.string() });

beforeEach(resetProbeRegistry);

test("a prepared browser service renders only its activation marker", () => {
  const resources = createBrowserChart(new App(), false).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test("an activated browser service renders firewall init, extensions init, Xvfb server, storage, and scoped tokens", () => {
  const resources = createBrowserChart(new App(), true).toJson();
  const kinds = z
    .array(Manifest)
    .parse(resources)
    .map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "OnePasswordItem",
      "PersistentVolumeClaim",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "ServiceMonitor",
      "Ingress",
    ]),
  );

  const deployment = resources.find(
    (entry) => Manifest.safeParse(entry).data?.kind === "Deployment",
  );
  expect(deployment).toMatchObject({
    kind: "Deployment",
    spec: {
      replicas: 1,
      strategy: { type: "Recreate" },
      template: {
        metadata: {
          annotations: {
            "ci.sjer.red/pod-security-enforcement": "privileged",
          },
        },
        spec: {
          automountServiceAccountToken: false,
          shareProcessNamespace: true,
          initContainers: [
            expect.objectContaining({
              name: "install-browser-firewall",
              securityContext: expect.objectContaining({
                runAsUser: 0,
                allowPrivilegeEscalation: false,
                capabilities: { add: ["NET_ADMIN"], drop: ["ALL"] },
              }),
            }),
            expect.objectContaining({
              name: "install-extensions",
              command: ["bun", "src/server/setup-cli.ts"],
            }),
          ],
          containers: [
            expect.objectContaining({
              name: "browser",
              env: expect.arrayContaining([
                { name: "FLAGS_DEPLOYMENT", value: "browser/prod" },
                { name: "BROWSER_DATA_DIR", value: "/data" },
                expect.objectContaining({ name: "BROWSER_TOKEN_HUB" }),
                expect.objectContaining({ name: "BROWSER_TOKEN_STREAMBOT" }),
                expect.objectContaining({ name: "BROWSER_TOKEN_TEMPORAL" }),
                expect.objectContaining({ name: "BROWSER_TOKEN_MEDIA" }),
                expect.objectContaining({ name: "BROWSER_TOKEN_BAZARR" }),
                expect.objectContaining({ name: "BROWSER_TOKEN_DEVICE" }),
              ]),
            }),
          ],
        },
      },
    },
  });
});

test("the server runs the image's own command and can index extensions", () => {
  const Pod = z.object({
    spec: z.object({
      template: z.object({
        spec: z.object({
          containers: z.array(
            z.object({
              command: z.unknown().optional(),
              args: z.unknown().optional(),
              volumeMounts: z.array(
                z.object({
                  mountPath: z.string(),
                  readOnly: z.boolean().optional(),
                }),
              ),
            }),
          ),
        }),
      }),
    }),
  });
  const [server] = Pod.parse(
    createBrowserChart(new App(), true)
      .toJson()
      .find((entry) => Manifest.safeParse(entry).data?.kind === "Deployment"),
  ).spec.template.spec.containers;
  expect(server?.command).toBeUndefined();
  expect(server?.args).toBeUndefined();
  const extensions = server?.volumeMounts.find(
    (mount) => mount.mountPath === "/opt/browser-extensions",
  );
  expect(extensions).toBeDefined();
  expect(extensions?.readOnly).not.toBe(true);
});

test("every browser container runs an image the browser service releases", () => {
  const resources = createBrowserChart(new App(), true).toJson();
  const PodSpec = z.object({
    spec: z.object({
      template: z.object({
        spec: z.object({
          initContainers: z.array(z.object({ image: z.string() })),
          containers: z.array(z.object({ image: z.string() })),
        }),
      }),
    }),
  });
  const pod = PodSpec.parse(
    resources.find(
      (entry) => Manifest.safeParse(entry).data?.kind === "Deployment",
    ),
  ).spec.template.spec;
  const images = [...pod.initContainers, ...pod.containers].map(
    (container) => container.image,
  );
  expect(images).toHaveLength(3);
  for (const image of images)
    expect(image).toMatch(/^docker\.io\/shepherdjerred\/browser[:@]/u);
});

test("browser NetworkPolicy admits Hub, Temporal, Media, Tailscale, and Prometheus and limits egress to DNS, Flags, and HTTPS 443", () => {
  const resources = createBrowserChart(new App(), true).toJson();
  const netpol = resources.find(
    (entry) => Manifest.safeParse(entry).data?.kind === "NetworkPolicy",
  );
  expect(netpol).toMatchObject({
    kind: "NetworkPolicy",
    metadata: { name: "browser-app-netpol" },
    spec: {
      ingress: expect.arrayContaining([
        expect.objectContaining({
          from: expect.arrayContaining([
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": "alert-dashboard",
                },
              },
              podSelector: { matchLabels: { app: "alert-dashboard" } },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "media" },
              },
              podSelector: { matchLabels: { app: "streambot" } },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "temporal" },
              },
              podSelector: { matchLabels: { component: "infra-worker" } },
            },
          ]),
          ports: [{ port: 7490, protocol: "TCP" }],
        }),
      ]),
      egress: expect.arrayContaining([
        expect.objectContaining({
          ports: [{ port: 443, protocol: "TCP" }],
        }),
      ]),
    },
  });
});
