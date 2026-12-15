import { expect, test } from "vitest";
import { App, Chart, Testing } from "cdk8s";
import { z } from "zod";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { createCloudflareTunnelCRD } from "./cloudflare-tunnel.ts";

const ClusterTunnelSchema = z.object({
  apiVersion: z.literal("networking.cfargotunnel.com/v1alpha2"),
  kind: z.literal("ClusterTunnel"),
  spec: z.object({ deployPatch: z.string() }),
});

const DeployPatchSchema = z.object({
  spec: z.object({
    template: z.object({
      spec: z.object({
        volumes: z.array(
          z.object({
            name: z.string(),
            configMap: z.object({
              name: z.string(),
              items: z.array(z.object({ key: z.string(), path: z.string() })),
              optional: z.boolean(),
            }),
          }),
        ),
        containers: z.tuple([
          z.object({
            name: z.literal("cloudflared"),
            image: z.string(),
            env: z.array(z.object({ name: z.string(), value: z.string() })),
            volumeMounts: z.array(
              z.object({
                name: z.string(),
                mountPath: z.string(),
                readOnly: z.boolean(),
              }),
            ),
          }),
        ]),
      }),
    }),
  }),
});

test("pins the operator-rendered cloudflared to the catalog and keeps the edge on IPv4", () => {
  const app = new App();
  const chart = new Chart(app, "cloudflare-tunnel", {
    disableResourceNameHashes: true,
  });
  createCloudflareTunnelCRD(chart);

  const tunnel = ClusterTunnelSchema.parse(Testing.synth(chart)[0]);
  const {
    containers: [container],
    volumes,
  } = DeployPatchSchema.parse(JSON.parse(tunnel.spec.deployPatch)).spec.template
    .spec;

  expect(container.image).toBe(
    `cloudflare/cloudflared:${versions["cloudflare/cloudflared"]}`,
  );
  expect(container.image).toMatch(/@sha256:[0-9a-f]{64}$/);
  expect(container.env).toContainEqual({
    name: "TUNNEL_EDGE_IP_VERSION",
    value: "4",
  });
  expect(volumes).toContainEqual({
    name: "homelab-origin-ca",
    configMap: {
      name: "homelab-ca-bundle",
      items: [{ key: "ca.crt", path: "ca.crt" }],
      optional: true,
    },
  });
  expect(container.volumeMounts).toContainEqual({
    name: "homelab-origin-ca",
    mountPath: "/etc/cloudflared/certs",
    readOnly: true,
  });
});
