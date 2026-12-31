import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  createProjectedKubernetesReader,
  type KubernetesReader,
} from "./projected-kubernetes-reader.ts";
import { TailscaleIngressIdentityError } from "./tailscale-ingress-error.ts";
import {
  createTrustedTailscaleProxyAddresses,
  type TailscaleIngressIdentity,
} from "./tailscale-ingress.ts";

const TEST_IDENTITY: TailscaleIngressIdentity = {
  namespace: "sample",
  name: "sample-operator-ingress",
  proxyNamespace: "tailscale",
  serviceName: "sample",
  port: 7400,
  host: "sample",
  directory: "/var/run/sample-ingress",
  parentLabels: {
    "tailscale.com/managed": "true",
    "tailscale.com/parent-resource-type": "ingress",
    "tailscale.com/parent-resource-ns": "sample",
    "tailscale.com/parent-resource": "sample-operator-ingress",
  },
};

function makeClusterFixture(
  identity: TailscaleIngressIdentity = TEST_IDENTITY,
) {
  const ingressUid = "ing-uid-1";
  const stsUid = "sts-uid-1";
  const stsName = "ts-sample-ingress";
  const proxyIp = "10.244.0.55";
  const siblingIp = "10.244.0.99";

  const annotations: Record<string, string> = {
    "tailscale.com/tags": "tag:sample",
  };
  const ingressMetadata: {
    name: string;
    namespace: string;
    uid: string;
    resourceVersion: string;
    deletionTimestamp: string | null;
    annotations: Record<string, string>;
  } = {
    name: identity.name,
    namespace: identity.namespace,
    uid: ingressUid,
    resourceVersion: "10",
    deletionTimestamp: null,
    annotations,
  };
  const ingress = {
    metadata: ingressMetadata,
    spec: {
      ingressClassName: "tailscale",
      defaultBackend: {
        service: {
          name: identity.serviceName,
          port: { number: identity.port },
        },
      },
      tls: [{ hosts: [identity.host] }],
    },
  };

  const stsLabels: Record<string, string> = { ...identity.parentLabels };
  const stsSelectorLabels: Record<string, string> = { app: ingressUid };
  const stsTemplateLabels: Record<string, string> = {
    app: ingressUid,
    ...identity.parentLabels,
  };
  const stsMetadata: {
    name: string;
    namespace: string;
    uid: string;
    resourceVersion: string;
    deletionTimestamp: string | null;
    labels: Record<string, string>;
  } = {
    name: stsName,
    namespace: identity.proxyNamespace,
    uid: stsUid,
    resourceVersion: "20",
    deletionTimestamp: null,
    labels: stsLabels,
  };
  const statefulSet = {
    metadata: stsMetadata,
    spec: {
      selector: { matchLabels: stsSelectorLabels },
      template: {
        metadata: {
          labels: stsTemplateLabels,
        },
      },
    },
  };

  const proxyPodLabels: Record<string, string> = {
    app: ingressUid,
    ...identity.parentLabels,
  };
  const proxyPodMetadata: {
    name: string;
    namespace: string;
    uid: string;
    resourceVersion: string;
    deletionTimestamp: string | null;
    labels: Record<string, string>;
    ownerReferences: {
      apiVersion: string;
      kind: string;
      name: string;
      uid: string;
      controller: boolean;
    }[];
  } = {
    name: `${stsName}-0`,
    namespace: identity.proxyNamespace,
    uid: "pod-uid-1",
    resourceVersion: "30",
    deletionTimestamp: null,
    labels: proxyPodLabels,
    ownerReferences: [
      {
        apiVersion: "apps/v1",
        kind: "StatefulSet",
        name: stsName,
        uid: stsUid,
        controller: true,
      },
    ],
  };
  const proxyPod = {
    metadata: proxyPodMetadata,
    status: {
      phase: "Running",
      podIP: proxyIp,
      podIPs: [{ ip: proxyIp }],
      conditions: [
        { type: "Ready", status: "True" },
        { type: "ContainersReady", status: "True" },
      ],
    },
  };

  const siblingPod = {
    metadata: {
      name: "ts-other-ingress-0",
      namespace: identity.proxyNamespace,
      uid: "pod-uid-other",
      resourceVersion: "31",
      labels: {
        app: "ing-uid-other",
        "tailscale.com/managed": "true",
        "tailscale.com/parent-resource-type": "ingress",
        "tailscale.com/parent-resource-ns": "other",
        "tailscale.com/parent-resource": "other-ingress",
      },
      ownerReferences: [],
    },
    status: {
      phase: "Running",
      podIP: siblingIp,
      podIPs: [{ ip: siblingIp }],
      conditions: [
        { type: "Ready", status: "True" },
        { type: "ContainersReady", status: "True" },
      ],
    },
  };

  const pods = [proxyPod, siblingPod];
  const read: KubernetesReader = async (path) => {
    if (
      path ===
      `/apis/networking.k8s.io/v1/namespaces/${identity.namespace}/ingresses/${identity.name}`
    ) {
      return structuredClone(ingress);
    }
    if (
      path.startsWith(`/api/v1/namespaces/${identity.proxyNamespace}/pods?`)
    ) {
      return { items: structuredClone(pods) };
    }
    if (
      path ===
      `/apis/apps/v1/namespaces/${identity.proxyNamespace}/statefulsets/${stsName}`
    ) {
      return structuredClone(statefulSet);
    }
    throw new Error(`Unexpected Kubernetes path: ${path}`);
  };

  return {
    ingress,
    statefulSet,
    proxyPod,
    siblingPod,
    pods,
    proxyIp,
    siblingIp,
    read,
  };
}

describe("createTrustedTailscaleProxyAddresses", () => {
  test("verifies Ingress, StatefulSet owner chain, and ready proxy Pod IP across two fenced snapshots", async () => {
    const fixture = makeClusterFixture();
    const read = vi.fn(fixture.read);
    const resolve = createTrustedTailscaleProxyAddresses(TEST_IDENTITY, {
      read,
      reportFailure: null,
    });

    await expect(resolve()).resolves.toEqual([fixture.proxyIp]);
    expect(read).toHaveBeenCalledTimes(6);
  });

  test("ignores unrelated resourceVersion churn between fenced snapshots", async () => {
    const fixture = makeClusterFixture();
    let ingressReads = 0;
    const resolve = createTrustedTailscaleProxyAddresses(TEST_IDENTITY, {
      read: async (path) => {
        if (path.includes("/ingresses/") && ++ingressReads === 2) {
          fixture.ingress.metadata.resourceVersion = "11";
          fixture.proxyPod.metadata.resourceVersion = "31";
          fixture.statefulSet.metadata.resourceVersion = "21";
        }
        return fixture.read(path);
      },
      reportFailure: null,
    });

    await expect(resolve()).resolves.toEqual([fixture.proxyIp]);
  });

  test("collects paginated proxy pod lists across continuation tokens", async () => {
    const fixture = makeClusterFixture();
    const resolve = createTrustedTailscaleProxyAddresses(TEST_IDENTITY, {
      read: async (path) => {
        if (path === "/api/v1/namespaces/tailscale/pods?limit=50") {
          return {
            metadata: { continue: "page-2" },
            items: [structuredClone(fixture.siblingPod)],
          };
        }
        if (
          path === "/api/v1/namespaces/tailscale/pods?limit=50&continue=page-2"
        ) {
          return {
            metadata: { continue: "" },
            items: [structuredClone(fixture.proxyPod)],
          };
        }
        return fixture.read(path);
      },
      reportFailure: null,
    });

    await expect(resolve()).resolves.toEqual([fixture.proxyIp]);
  });

  test.each([
    [
      "public funnel enabled",
      (f: ReturnType<typeof makeClusterFixture>) => {
        f.ingress.metadata.annotations["tailscale.com/funnel"] = "true";
      },
    ],
    [
      "deleting ingress",
      (f: ReturnType<typeof makeClusterFixture>) => {
        f.ingress.metadata.deletionTimestamp = "2026-01-01T00:00:00Z";
      },
    ],
    [
      "duplicate IP across tailscale namespace",
      (f: ReturnType<typeof makeClusterFixture>) => {
        f.siblingPod.status.podIP = f.proxyIp;
      },
    ],
    [
      "proxy pod missing Ready condition",
      (f: ReturnType<typeof makeClusterFixture>) => {
        f.proxyPod.status.conditions[0]!.status = "False";
      },
    ],
    [
      "proxy pod wrong StatefulSet owner",
      (f: ReturnType<typeof makeClusterFixture>) => {
        f.proxyPod.metadata.ownerReferences[0]!.kind = "Deployment";
      },
    ],
    [
      "StatefulSet selector mismatch",
      (f: ReturnType<typeof makeClusterFixture>) => {
        f.statefulSet.spec.selector.matchLabels["app"] = "wrong-uid";
      },
    ],
    [
      "StatefulSet parent-resource tampered",
      (f: ReturnType<typeof makeClusterFixture>) => {
        f.statefulSet.metadata.labels["tailscale.com/parent-resource"] =
          "other-ingress";
      },
    ],
  ])(
    "fails closed with verification_failed when %s",
    async (_label, mutate) => {
      const fixture = makeClusterFixture();
      mutate(fixture);
      const resolve = createTrustedTailscaleProxyAddresses(TEST_IDENTITY, {
        read: fixture.read,
        reportFailure: null,
      });

      await expect(resolve()).rejects.toMatchObject({
        name: "TailscaleIngressIdentityError",
        reason: "verification_failed",
        message: "private ingress identity could not be verified",
      });
    },
  );

  test("rejects mid-rollout Pod IP drift between fenced snapshots", async () => {
    const fixture = makeClusterFixture();
    let podListReads = 0;
    const resolve = createTrustedTailscaleProxyAddresses(TEST_IDENTITY, {
      read: async (path) => {
        if (path.includes("/pods?") && ++podListReads === 2) {
          fixture.proxyPod.status.podIP = "10.244.0.56";
          fixture.proxyPod.status.podIPs = [{ ip: "10.244.0.56" }];
        }
        return fixture.read(path);
      },
      reportFailure: null,
    });

    await expect(resolve()).rejects.toBeInstanceOf(
      TailscaleIngressIdentityError,
    );
  });

  test("reports verification failures to reportFailure and wraps unexpected errors as unavailable", async () => {
    const reports: unknown[] = [];
    const failure = new Error("KUBE_HTTP_403");
    const resolve = createTrustedTailscaleProxyAddresses(TEST_IDENTITY, {
      read: () => Promise.reject(failure),
      reportFailure: (message, error, context) =>
        reports.push([message, error, context]),
    });

    await expect(resolve()).rejects.toMatchObject({
      name: "TailscaleIngressIdentityError",
      reason: "verification_unavailable",
      message: "private ingress identity verification unavailable",
      cause: failure,
    });
    expect(reports).toEqual([
      [
        "ingress_identity_verification_failed",
        failure,
        { operation: "ingress-identity", service: "sample" },
      ],
    ]);
  });
});

describe("createProjectedKubernetesReader", () => {
  test("reads projected token and CA bundle, attaches Bearer auth, and parses bounded JSON", async () => {
    const dir = await mkdtemp(
      nodePath.join(tmpdir(), "tailscale-ingress-test-"),
    );
    try {
      await Promise.all([
        writeFile(nodePath.join(dir, "token"), "secret-projected-token\n"),
        writeFile(
          nodePath.join(dir, "ca.crt"),
          "-----BEGIN CERTIFICATE-----\n",
        ),
      ]);
      const calls: { url: string; auth: string | null }[] = [];
      const read = createProjectedKubernetesReader({
        directory: dir,
        service: "sample",
        fetch: async (input, init) => {
          const url = input instanceof URL ? input.toString() : String(input);
          const headers = new Headers(init?.headers);
          calls.push({ url, auth: headers.get("authorization") });
          return Response.json({ ok: true }, { status: 200 });
        },
      });

      await expect(read("/api/v1/namespaces/tailscale/pods")).resolves.toEqual({
        ok: true,
      });
      expect(calls).toEqual([
        {
          url: "https://kubernetes.default.svc/api/v1/namespaces/tailscale/pods",
          auth: "Bearer secret-projected-token",
        },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("rejects responses exceeding byte bound and non-200 HTTP responses", async () => {
    const dir = await mkdtemp(
      nodePath.join(tmpdir(), "tailscale-ingress-bound-"),
    );
    const errorSpy = vi.spyOn(console, "error").mockReturnValue();
    try {
      await Promise.all([
        writeFile(nodePath.join(dir, "token"), "tok"),
        writeFile(nodePath.join(dir, "ca.crt"), "ca"),
      ]);

      const oversized = createProjectedKubernetesReader({
        directory: dir,
        service: "sample",
        bound: 8,
        fetch: async () =>
          Response.json({ payload: "too-large-for-cap" }, { status: 200 }),
      });
      await expect(oversized("/api/v1/pods")).rejects.toMatchObject({
        name: "TailscaleIngressIdentityError",
        reason: "verification_unavailable",
      });

      const forbidden = createProjectedKubernetesReader({
        directory: dir,
        service: "sample",
        fetch: async () => new Response("forbidden", { status: 403 }),
      });
      await expect(forbidden("/api/v1/pods")).rejects.toMatchObject({
        name: "TailscaleIngressIdentityError",
        reason: "verification_unavailable",
      });
    } finally {
      errorSpy.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
