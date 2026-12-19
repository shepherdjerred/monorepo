import { beforeEach, expect, test } from "vitest";
import { App, Chart, Size } from "cdk8s";
import { PersistentVolumeClaim } from "cdk8s-plus-31";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { createPlexDeployment } from "./plex.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

beforeEach(resetProbeRegistry);

const IngressPolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({ name: z.literal("plex-lan-ingress-policy") }),
  spec: z.object({
    ingress: z.array(
      z.object({
        from: z.array(
          z.object({
            ipBlock: z.object({
              cidr: z.string(),
              except: z.array(z.string()).optional(),
            }),
          }),
        ),
        ports: z.array(z.object({ port: z.number(), protocol: z.string() })),
      }),
    ),
  }),
});

function plexIngressRules() {
  const app = new App();
  const chart = new Chart(app, "media", {
    namespace: "media",
    disableResourceNameHashes: true,
  });
  createPlexDeployment(chart, {
    tv: new PersistentVolumeClaim(chart, "tv", { storage: Size.gibibytes(1) }),
    movies: new PersistentVolumeClaim(chart, "movies", {
      storage: Size.gibibytes(1),
    }),
  });
  const policy = parseAllDocuments(app.synthYaml())
    .map((document) => IngressPolicySchema.safeParse(document.toJS()))
    .find((result) => result.success);
  if (policy?.data === undefined)
    throw new Error("plex-lan-ingress-policy not rendered");
  return policy.data.spec.ingress;
}

test("admits the router's Remote Access forward from the internet on 32400 only", () => {
  const publicRules = plexIngressRules().filter((rule) =>
    rule.from.some((peer) => peer.ipBlock.cidr === "0.0.0.0/0"),
  );
  expect(publicRules).toHaveLength(1);
  expect(publicRules[0]?.ports).toEqual([{ port: 32_400, protocol: "TCP" }]);
  expect(publicRules[0]?.from[0]?.ipBlock.except).toEqual(
    expect.arrayContaining(["10.0.0.0/8", "192.168.0.0/16", "100.64.0.0/10"]),
  );
});
