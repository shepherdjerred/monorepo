import { describe, expect, it } from "vitest";
import type { ManagedResource } from "homelab/scripts/argocd/argocd-apply-safety.ts";
import type { RetiredRouteRelease } from "#lib/delivery/retired-route-prune.ts";
import { enforcementStagingSyncPrunes } from "./enforcement-staging-sync-prune.ts";

const APPLICATION = "starlight-karma-bot-prod";
const NAMESPACE = "starlight-karma-bot-prod";
const SOURCE = {
  chart: APPLICATION,
  repoURL: "https://charts.tailnet-1a49.ts.net",
  targetRevision: "2.0.0-99",
};

function stagingPolicy(overrides: { stage?: string; uid?: string } = {}) {
  const name = `enforcement-staging-${NAMESPACE}`;
  return {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: {
      name,
      namespace: NAMESPACE,
      uid: overrides.uid ?? "staging-uid",
      annotations: {
        "argocd.argoproj.io/tracking-id": `${APPLICATION}:networking.k8s.io/NetworkPolicy:${NAMESPACE}/${name}`,
        "homelab.sjer.red/enforcement-stage": overrides.stage ?? "enforced",
      },
    },
    spec: {
      egress: [{}],
      ingress: [{}],
      podSelector: {
        matchLabels: { "homelab.sjer.red/enforcement-staging": "never" },
      },
      policyTypes: ["Ingress", "Egress"],
    },
  };
}

function managed(object: {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace: string };
}): ManagedResource {
  const slash = object.apiVersion.indexOf("/");
  return {
    group: slash === -1 ? "" : object.apiVersion.slice(0, slash),
    kind: object.kind,
    namespace: object.metadata.namespace,
    name: object.metadata.name,
    liveState: JSON.stringify(object),
  };
}

const configMap = {
  apiVersion: "v1",
  kind: "ConfigMap",
  metadata: { name: "retired-settings", namespace: NAMESPACE, uid: "cm-uid" },
};

function application(uid = "app-uid") {
  return {
    metadata: { name: APPLICATION, uid },
    spec: {
      source: structuredClone(SOURCE),
      destination: { namespace: NAMESPACE },
    },
  };
}

const release: RetiredRouteRelease = {
  application: APPLICATION,
  chart: APPLICATION,
  namespace: NAMESPACE,
  environmentId: "starlight-karma-bot/prod",
  revision: "2.0.0-99",
  source: () => SOURCE,
};

/**
 * An Argo API double. `live` is what the managed-resources and resource
 * endpoints return; `applications` is returned in order by successive reads
 * of the Application itself (the last one repeats).
 */
function argo(input: {
  obsolete: ManagedResource[];
  live: Record<string, unknown>;
  applications?: unknown[];
  manifests?: unknown[];
}) {
  const applications = input.applications ?? [application()];
  const calls: string[] = [];
  let reads = 0;
  const read = async (path: string): Promise<unknown> => {
    calls.push(path);
    if (path.endsWith("/managed-resources")) return { items: input.obsolete };
    if (path.includes("/manifests?"))
      return {
        manifests: (input.manifests ?? []).map((manifest) =>
          JSON.stringify(manifest),
        ),
      };
    if (path.includes("/resource?")) {
      const query = new URLSearchParams(path.split("?")[1]);
      return {
        manifest: JSON.stringify(input.live[query.get("resourceName") ?? ""]),
      };
    }
    const next = applications[Math.min(reads, applications.length - 1)];
    reads += 1;
    return structuredClone(next);
  };
  return { read, calls };
}

describe("enforcementStagingSyncPrunes", () => {
  it("uses the owned Application destination when a v1 selection omits namespace", async () => {
    const policy = stagingPolicy();
    const { read } = argo({
      obsolete: [managed(policy)],
      live: { [policy.metadata.name]: policy },
    });
    await expect(
      enforcementStagingSyncPrunes({ ...release, namespace: undefined }, read),
    ).resolves.toBe(true);
  });

  it("refuses unrelated obsolete resources revealed by a hard refresh", async () => {
    const policy = stagingPolicy();
    let refreshed = false;
    const { read } = argo({
      obsolete: [managed(policy), managed(configMap)],
      live: { [policy.metadata.name]: policy },
    });
    const refreshingRead = async (path: string) => {
      if (path.endsWith("?refresh=hard")) refreshed = true;
      if (!refreshed && path.endsWith("/managed-resources"))
        return { items: [managed(policy)] };
      return await read(path);
    };
    await expect(
      enforcementStagingSyncPrunes(release, refreshingRead),
    ).resolves.toBe(false);
    expect(refreshed).toBe(true);
  });

  it("prunes when the only obsolete resource is a proven retired staging policy", async () => {
    const policy = stagingPolicy();
    const { read, calls } = argo({
      obsolete: [managed(policy)],
      live: { [policy.metadata.name]: policy },
    });
    await expect(enforcementStagingSyncPrunes(release, read)).resolves.toBe(
      true,
    );
    expect(calls[0]).toBe(`${APPLICATION}/managed-resources`);
    expect(
      calls.filter((path) => path === `${APPLICATION}?refresh=hard`),
    ).toHaveLength(2);
  });

  it("does not prune a staging policy beside any other obsolete resource", async () => {
    const policy = stagingPolicy();
    const { read, calls } = argo({
      obsolete: [managed(policy), managed(configMap)],
      live: {
        [policy.metadata.name]: policy,
        [configMap.metadata.name]: configMap,
      },
    });
    await expect(enforcementStagingSyncPrunes(release, read)).resolves.toBe(
      false,
    );
    expect(calls).toEqual([`${APPLICATION}/managed-resources`]);
  });

  it("does not prune when the staging policy fails its retirement proof", async () => {
    const cached = stagingPolicy();
    const open = stagingPolicy({ stage: "open" });
    const { read, calls } = argo({
      obsolete: [managed(cached)],
      live: { [open.metadata.name]: open },
    });
    await expect(enforcementStagingSyncPrunes(release, read)).resolves.toBe(
      false,
    );
    // It reached the native read the assertion refuses, then stopped.
    expect(calls.some((path) => path.includes("/resource?"))).toBe(true);
    expect(calls.at(-1)).toContain("/resource?");
  });

  it("does not prune a staging policy the selected render still contains", async () => {
    const policy = stagingPolicy();
    const { read } = argo({
      obsolete: [managed(policy)],
      live: { [policy.metadata.name]: policy },
      manifests: [
        {
          apiVersion: "networking.k8s.io/v1",
          kind: "NetworkPolicy",
          metadata: { name: policy.metadata.name },
        },
      ],
    });
    await expect(enforcementStagingSyncPrunes(release, read)).resolves.toBe(
      false,
    );
  });

  it("does not prune when the Application changes during the proof", async () => {
    const policy = stagingPolicy();
    const { read } = argo({
      obsolete: [managed(policy)],
      live: { [policy.metadata.name]: policy },
      applications: [
        application(),
        application(),
        application("replacement-uid"),
      ],
    });
    await expect(enforcementStagingSyncPrunes(release, read)).resolves.toBe(
      false,
    );
  });

  it("does not prune when the release does not own the Application's source", async () => {
    const policy = stagingPolicy();
    const { read } = argo({
      obsolete: [managed(policy)],
      live: { [policy.metadata.name]: policy },
    });
    await expect(
      enforcementStagingSyncPrunes(
        {
          ...release,
          source: () => {
            throw new Error("not this release's Application");
          },
        },
        read,
      ),
    ).resolves.toBe(false);
  });

  it("does not prune a staging policy outside the destination namespace or with nothing obsolete", async () => {
    const policy = stagingPolicy();
    const { read } = argo({
      obsolete: [managed(policy)],
      live: { [policy.metadata.name]: policy },
    });
    await expect(
      enforcementStagingSyncPrunes({ ...release, namespace: "other" }, read),
    ).resolves.toBe(false);
    await expect(
      enforcementStagingSyncPrunes(
        release,
        argo({ obsolete: [], live: {} }).read,
      ),
    ).resolves.toBe(false);
  });
});
