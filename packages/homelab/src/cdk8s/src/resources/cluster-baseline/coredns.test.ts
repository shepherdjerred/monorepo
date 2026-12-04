import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { Chart, Testing } from "cdk8s";
import {
  COREDNS_COREFILE,
  MAGICDNS_RESOLVER,
  TAILNET_DNS_ZONE,
  createCoreDnsCorefile,
} from "./coredns.ts";
import { tailnetNamesIn } from "@shepherdjerred/homelab/cdk8s/src/platform-model/tailnet-names.ts";

/**
 * SHA-256 of the Corefile read back from both live CoreDNS replicas after
 * INC-12's mitigation (2026-12-04 03:01Z, config SHA512 5a50c99c…). A change
 * here is a live DNS change: verify the new Corefile loads on both replicas
 * before updating this pin.
 */
const LIVE_COREFILE_SHA256 =
  "756ad6c846d2eb9bb548fd1797a4f03c0daf8ee61f09b58340171844c9de1a3d";

function serverBlock(zone: string): string {
  const start = COREDNS_COREFILE.indexOf(`${zone}:53 {\n`);
  if (start === -1) throw new Error(`No server block for ${zone}`);
  const end = COREDNS_COREFILE.indexOf("\n}\n", start);
  return COREDNS_COREFILE.slice(start, end + 3);
}

function templatePattern(): RegExp {
  const match = /match "([^"]+)"/.exec(serverBlock(TAILNET_DNS_ZONE));
  if (match?.[1] === undefined) throw new Error("No template match pattern");
  return new RegExp(match[1]);
}

describe("CoreDNS Corefile", () => {
  test("is byte-identical to the Corefile verified live", () => {
    expect(createHash("sha256").update(COREDNS_COREFILE).digest("hex")).toBe(
      LIVE_COREFILE_SHA256,
    );
  });

  test("keeps the Talos default block as the root zone", () => {
    expect(COREDNS_COREFILE.startsWith(".:53 {\n")).toBe(true);
    expect(serverBlock(".")).toContain("forward . /etc/resolv.conf {");
  });

  test("names no tailnet host outside MagicDNS", () => {
    expect(tailnetNamesIn(COREDNS_COREFILE)).toEqual([]);
  });

  test("resolves the tailnet zone through MagicDNS only", () => {
    const forwards = serverBlock(TAILNET_DNS_ZONE)
      .split("\n")
      .filter((line) => line.trim().startsWith("forward "));
    expect(forwards).toEqual([`    forward . ${MAGICDNS_RESOLVER} {`]);
  });

  test.each([
    "github.com.tailnet-1a49.ts.net.",
    "beta.scout-for-lol.com.tailnet-1a49.ts.net.",
    "feeds-reader-service.feeds.svc.cluster.local.tailnet-1a49.ts.net.",
  ])("answers search expansion %s locally", (name) => {
    expect(templatePattern().test(name)).toBe(true);
  });

  test.each([
    "seaweedfs-s3.tailnet-1a49.ts.net.",
    "charts.tailnet-1a49.ts.net.",
    "tailnet-1a49.ts.net.",
  ])("passes tailnet name %s to MagicDNS", (name) => {
    expect(templatePattern().test(name)).toBe(false);
  });

  test("renders the coredns ConfigMap protected from pruning and deletion", () => {
    const chart = new Chart(Testing.app(), "test");
    createCoreDnsCorefile(chart);
    const [configMap] = Testing.synth(chart);
    expect(configMap).toMatchObject({
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: {
        name: "coredns",
        namespace: "kube-system",
        annotations: {
          "argocd.argoproj.io/sync-options": "Delete=false,Prune=false",
        },
      },
      data: { Corefile: COREDNS_COREFILE },
    });
  });
});
