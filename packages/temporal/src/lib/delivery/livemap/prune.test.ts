import { describe, expect, it } from "vitest";
import { livemapSyncPrunes } from "./prune.ts";
import type { RetiredRouteRelease } from "#lib/delivery/retired-route-prune.ts";

const app = "minecraft-tsmc-companion";
const revision = "2.0.0-1025448";
const source = { chart: app, targetRevision: revision };
const release: RetiredRouteRelease = {
  application: app,
  chart: app,
  namespace: "minecraft-tsmc",
  environmentId: "minecraft/tsmc",
  revision,
  source: () => structuredClone(source),
};

function canonicalManifests() {
  return [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "minecraft-tsmc-livemap",
        namespace: "minecraft-tsmc",
      },
      spec: {
        selector: { app: "minecraft-tsmc" },
        ports: [
          {
            name: "livemap",
            protocol: "TCP",
            port: 8100,
            targetPort: 8100,
          },
        ],
      },
    },
    {
      apiVersion: "networking.cfargotunnel.com/v1alpha1",
      kind: "TunnelBinding",
      metadata: {
        name: "apps-minecraft-tsmc-livemap-cf-tunnel",
        namespace: "minecraft-tsmc",
      },
      subjects: [
        {
          kind: "Service",
          name: "minecraft-tsmc-livemap",
          spec: { fqdn: "livemap.ts-mc.net" },
        },
      ],
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: {
        name: "apps-minecraft-tsmc-livemap-ingress",
        namespace: "minecraft-tsmc",
      },
      spec: {
        defaultBackend: {
          service: { name: "minecraft-tsmc-livemap" },
        },
        tls: [{ hosts: ["livemap.ts-mc.net"] }],
      },
    },
  ];
}

function reader(liveBinding = canonicalManifests()[0]) {
  const calls: string[] = [];
  return {
    calls,
    read: async (path: string): Promise<unknown> => {
      calls.push(path);
      if (path.endsWith("?refresh=hard"))
        return {
          spec: { source: structuredClone(source), ignoreDifferences: [] },
        };
      if (path.endsWith("/manifests?revision=" + revision))
        return {
          manifests: canonicalManifests().map((manifest) =>
            JSON.stringify(manifest),
          ),
        };
      if (path.includes("/resource?"))
        return { manifest: JSON.stringify(liveBinding) };
      throw new Error(`Unexpected read ${path}`);
    },
  };
}

describe("Minecraft LiveMap route pruning", () => {
  it("keeps an ordinary guarded sync available while the canonical target is still legacy", async () => {
    const legacyBinding = structuredClone(canonicalManifests()[1]);
    if (legacyBinding?.kind !== "TunnelBinding") throw new Error("fixture");
    legacyBinding.subjects = [
      {
        kind: "Service",
        name: "minecraft-tsmc-bluemap",
        spec: { fqdn: "livemap.ts-mc.net" },
      },
    ];
    const fixture = reader(legacyBinding);

    await expect(livemapSyncPrunes(release, fixture.read)).resolves.toBe(false);
    expect(
      fixture.calls.some((path) => path.endsWith("/managed-resources")),
    ).toBe(false);
  });

  it("requires the frozen render to contain the canonical route", async () => {
    const fixture = reader();
    fixture.read = async (path) => {
      fixture.calls.push(path);
      if (path.endsWith("?refresh=hard"))
        return {
          spec: { source: structuredClone(source), ignoreDifferences: [] },
        };
      if (path.includes("/manifests?revision=")) return { manifests: [] };
      throw new Error(`Unexpected read ${path}`);
    };
    await expect(livemapSyncPrunes(release, fixture.read)).rejects.toThrow(
      "canonical hostname and Service in the frozen render",
    );
  });

  it("refuses a simultaneous Argo operation before any prune decision", async () => {
    const fixture = reader();
    fixture.read = async (path) => {
      fixture.calls.push(path);
      if (path.endsWith("?refresh=hard"))
        return {
          operation: { sync: {} },
          spec: { source: structuredClone(source), ignoreDifferences: [] },
        };
      throw new Error(`Unexpected read ${path}`);
    };
    await expect(livemapSyncPrunes(release, fixture.read)).rejects.toThrow(
      "settled, owned Application operation",
    );
  });

  it("does not inspect or authorize another Application", async () => {
    const fixture = reader();
    await expect(
      livemapSyncPrunes(
        { ...release, application: "another-app" },
        fixture.read,
      ),
    ).resolves.toBe(false);
    expect(fixture.calls).toEqual([]);
  });
});
