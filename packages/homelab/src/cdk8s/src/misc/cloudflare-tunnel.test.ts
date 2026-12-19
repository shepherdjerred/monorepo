import { expect, test } from "vitest";
import { App, Chart, Testing } from "cdk8s";
import { z } from "zod";
import { createCloudflareTunnelBinding } from "./cloudflare-tunnel.ts";

const TunnelBindingSchema = z.object({
  kind: z.literal("TunnelBinding"),
  metadata: z.object({ name: z.literal("test-test-binding") }),
  subjects: z.tuple([
    z.object({
      kind: z.literal("Service"),
      name: z.literal("test-service"),
      spec: z.object({
        fqdn: z.literal("test.sjer.red"),
        http2Origin: z.literal(false),
        noTlsVerify: z.literal(false),
        caPool: z.string().optional(),
        protocol: z.string().optional(),
        proxyAddress: z.literal("127.0.0.1"),
        proxyPort: z.literal(0),
        proxyType: z.literal(""),
      }),
    }),
  ]),
});

test.each([
  { name: "operator-owned TunnelBinding defaults", origin: {} },
  {
    name: "TunnelBinding defaults and a route-specific CA bundle",
    origin: { protocol: "https", caPool: "origin-ca.pem" } as const,
  },
])("declares $name", ({ origin }) => {
  const app = new App();
  const chart = new Chart(app, "test", {
    namespace: "test",
    disableResourceNameHashes: true,
  });
  createCloudflareTunnelBinding(chart, "test-binding", {
    serviceName: "test-service",
    hostname: {
      hostname: "test.sjer.red",
      namespace: "test",
      service: "test-service",
    },
    port: 8080,
    disableProbe: true,
    ...origin,
  });

  const result = Testing.synth(chart)
    .map((manifest) => TunnelBindingSchema.safeParse(manifest))
    .find((candidate) => candidate.success);
  if (!result?.success) {
    throw new Error("TunnelBinding manifest was not synthesized");
  }

  expect(result.data).toEqual({
    kind: "TunnelBinding",
    metadata: { name: "test-test-binding" },
    subjects: [
      {
        kind: "Service",
        name: "test-service",
        spec: {
          fqdn: "test.sjer.red",
          http2Origin: false,
          noTlsVerify: false,
          proxyAddress: "127.0.0.1",
          proxyPort: 0,
          proxyType: "",
          ...origin,
        },
      },
    ],
  });
});
