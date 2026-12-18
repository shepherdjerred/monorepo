import { expect, test } from "vitest";
import path from "node:path";
import { z } from "zod";
import { MANAGED_SYNC } from "@shepherdjerred/homelab/scripts/argocd/argocd-managed-sync.ts";
import {
  runArgocdCommand,
  serveIntroducedResourceLookup,
  serveWorkerPreflight,
} from "./argocd-script-support.ts";
import {
  readArgocdApiContract,
  resourceOutsideApplicationMessage,
} from "@shepherdjerred/homelab/cdk8s/scripts/argocd-api-contract.ts";

function workerDeploymentManagedResource(options: {
  readonly targetApp: string;
  readonly namespace?: string;
}): Record<string, unknown> {
  return {
    group: "apps",
    kind: "Deployment",
    name: "worker",
    ...(options.namespace === undefined
      ? {}
      : { namespace: options.namespace }),
    liveState: JSON.stringify({
      spec: { selector: { matchLabels: { app: "worker" } } },
    }),
    targetState: JSON.stringify({
      spec: { selector: { matchLabels: { app: options.targetApp } } },
    }),
  };
}

async function runSyncManaged(origin: string, revision?: string) {
  const { exitCode, stderr } = await runArgocdCommand(
    [
      "bun",
      "--no-install",
      "scripts/argocd/argocd.ts",
      "sync-managed",
      "worker",
      ...(revision === undefined ? [] : ["--revision", revision]),
      "--timeout",
      "1",
    ],
    {
      cwd: path.resolve(import.meta.dir, "../../.."),
      env: {
        ...Bun.env,
        ARGOCD_SERVER_URL: origin,
        ARGOCD_TOKEN: "test-token",
      },
    },
  );
  return { exitCode, stderr };
}

test("sync-managed rejects detached operations", async () => {
  const { exitCode, stderr } = await runArgocdCommand(
    [
      "bun",
      "--no-install",
      "scripts/argocd/argocd.ts",
      "sync-managed",
      "worker",
      "--async",
    ],
    { cwd: path.resolve(import.meta.dir, "../../..") },
  );

  expect(exitCode).not.toBe(0);
  expect(stderr).toContain(
    "sync-managed is bounded and does not support --async",
  );
});

test("sync-managed preflights immutable changes before submitting", async () => {
  const { server, syncPosts } = serveWorkerPreflight({
    managedResources: [
      workerDeploymentManagedResource({
        namespace: "worker",
        targetApp: "api",
      }),
    ],
  });

  try {
    const { exitCode, stderr } = await runSyncManaged(server.url.origin);

    expect(exitCode).not.toBe(0);
    expect(stderr).toContain(
      "apps/Deployment worker/worker changes immutable /spec/selector",
    );
    expect(syncPosts()).toBe(0);
  } finally {
    await server.stop(true);
  }
});

test("sync-managed preflights the requested revision", async () => {
  const { server, syncPosts } = serveWorkerPreflight({
    managedResources: [
      workerDeploymentManagedResource({
        namespace: "worker",
        targetApp: "worker",
      }),
    ],
    manifests: [
      JSON.stringify({
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "worker" },
        spec: { selector: { matchLabels: { app: "api" } } },
      }),
    ],
    onManifestsRevision(revision) {
      expect(revision).toBe("2.0.0-43");
    },
  });

  try {
    const { exitCode, stderr } = await runSyncManaged(
      server.url.origin,
      "2.0.0-43",
    );

    expect(exitCode).not.toBe(0);
    expect(stderr).toContain(
      "apps/Deployment worker/worker changes immutable /spec/selector",
    );
    expect(syncPosts()).toBe(0);
  } finally {
    await server.stop(true);
  }
});

test("sync-managed preflights a resource the requested revision introduces", async () => {
  const resourceQueries: string[] = [];
  const { server, syncPosts } = serveWorkerPreflight({
    // The configured revision does not know about the StatefulSet at all.
    managedResources: [],
    manifests: [
      JSON.stringify({
        apiVersion: "apps/v1",
        kind: "StatefulSet",
        metadata: { name: "index", namespace: "worker" },
        spec: { selector: { matchLabels: { app: "index-v2" } } },
      }),
    ],
    onManifestsRevision(revision) {
      expect(revision).toBe("2.0.0-43");
    },
    onResource(url) {
      resourceQueries.push(url.search);
      return Response.json({
        manifest: JSON.stringify({
          apiVersion: "apps/v1",
          kind: "StatefulSet",
          metadata: { name: "index", namespace: "worker" },
          spec: { selector: { matchLabels: { app: "index" } } },
        }),
      });
    },
  });

  try {
    const { exitCode, stderr } = await runSyncManaged(
      server.url.origin,
      "2.0.0-43",
    );

    expect(exitCode).not.toBe(0);
    expect(stderr).toContain(
      "apps/StatefulSet worker/index changes immutable /spec/selector",
    );
    expect(resourceQueries).toHaveLength(1);
    expect(resourceQueries[0]).toContain("resourceName=index");
    expect(resourceQueries[0]).toContain("namespace=worker");
    expect(syncPosts()).toBe(0);
  } finally {
    await server.stop(true);
  }
});

// ArgoCD does not answer a resource outside the Application's live tree with a
// 404. It fails the lookup with `codes.InvalidArgument` — HTTP 400 — so the
// preflight's 404 branch never fires for the very case it exists to allow: a
// resource the requested revision introduces, which by definition has no live
// object yet. Reading that as a hard error failed `argocd-sync` on every main
// build once the revision declared a Job the live tree did not carry.

test("sync-managed treats a resource outside the live tree as a creation", async () => {
  // The absent-resource response comes from the recorded contract rather than a
  // literal typed here, so this test and the offline contract tests cannot drift
  // apart — separate fakes agreeing with each other, and both being wrong, is
  // exactly how the original bug survived.
  const contract = await readArgocdApiContract();
  const absent = contract.cases.find(
    (entry) => entry.name === "resource-absent-from-application",
  );
  if (absent === undefined) {
    throw new Error("contract is missing resource-absent-from-application");
  }
  // The recording is against another application and resource name, so rebuild
  // its message for this fixture's identity using the server's own format.
  const message = resourceOutsideApplicationMessage({
    ...absent,
    request: {
      application: "worker",
      query: { resourceName: "index-init", kind: "Job", group: "batch" },
    },
  });
  const { server, syncPosts, resourceQueries } = serveIntroducedResourceLookup({
    response: {
      status: absent.response.status,
      body: { error: message, code: 3, message },
    },
  });
  try {
    const { exitCode, stderr } = await runSyncManaged(
      server.url.origin,
      "2.0.0-43",
    );

    expect(stderr).not.toContain("Could not read live");
    expect(exitCode).toBe(0);
    expect(resourceQueries).toHaveLength(1);
    expect(resourceQueries[0]).toContain("resourceName=index-init");
    expect(syncPosts()).toBe(1);
  } finally {
    await server.stop(true);
  }
});

test("sync-managed still fails on an unrecognized 400 from the resource endpoint", async () => {
  const { server, syncPosts } = serveIntroducedResourceLookup({
    response: {
      status: 400,
      body: {
        error: "server misconfigured",
        code: 3,
        message: "server misconfigured",
      },
    },
  });
  try {
    const { exitCode, stderr } = await runSyncManaged(
      server.url.origin,
      "2.0.0-43",
    );

    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("Could not read live Job index-init for worker");
    expect(stderr).toContain("server misconfigured");
    expect(syncPosts()).toBe(0);
  } finally {
    await server.stop(true);
  }
});

const RETRY_REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const DISCOVERY_FAILURE =
  'one or more synchronization tasks are not valid: failed to discover server resources for group version rbac.authorization.k8s.io/v1: Get "https://10.96.0.1:443/apis/rbac.authorization.k8s.io/v1?timeout=32s": net/http: request canceled (Client.Timeout exceeded while awaiting headers)';

/**
 * A fake ArgoCD whose owned operation fails its first attempt the way INC-147
 * did and then reports what ArgoCD's controller does with a retry strategy:
 * the same operation back in `Running` with `retryCount` 1, then `last`.
 */
function serveRetriedSync(
  last: (operation: Record<string, unknown>) => Record<string, unknown>,
) {
  let requested: Record<string, unknown> | undefined;
  let polls = 0;
  const posted: unknown[] = [];
  const { server } = serveWorkerPreflight({
    managedResources: [
      workerDeploymentManagedResource({
        namespace: "worker",
        targetApp: "worker",
      }),
    ],
    manifests: [
      JSON.stringify({
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "worker", namespace: "worker" },
        spec: { selector: { matchLabels: { app: "worker" } } },
      }),
    ],
    async onSync(request) {
      const body = z
        .object({
          infos: z.array(z.object({ name: z.string(), value: z.string() })),
          revision: z.string(),
          retryStrategy: z.unknown(),
        })
        .loose()
        .parse(await request.json());
      posted.push(body);
      requested = {
        info: body.infos,
        initiatedBy: { username: "delivery" },
        retry: body.retryStrategy,
        sync: { revision: body.revision },
      };
      return Response.json({ operation: requested });
    },
    onApplicationGet() {
      if (requested === undefined) return Response.json({ status: {} });
      polls += 1;
      const startedAt = "2026-12-18T09:48:57Z";
      return Response.json(
        polls <= 2
          ? {
              operation: requested,
              status: {
                operationState: {
                  phase: "Running",
                  message: `${DISCOVERY_FAILURE}. Retrying attempt #1 at 2026-12-18T09:51:02Z.`,
                  retryCount: 1,
                  startedAt,
                  finishedAt: "2026-12-18T09:50:52Z",
                  operation: requested,
                },
              },
            }
          : { status: { operationState: { startedAt, ...last(requested) } } },
      );
    },
  });
  return { server, posted };
}

async function runOwnedSyncManaged(origin: string) {
  return await runArgocdCommand(
    [
      "bun",
      "--no-install",
      "scripts/argocd/argocd.ts",
      "sync-managed",
      "worker",
      "--revision",
      "2.0.0-43",
      "--request-id",
      RETRY_REQUEST_ID,
      "--timeout",
      "30",
    ],
    {
      cwd: path.resolve(import.meta.dir, "../../.."),
      env: {
        ...Bun.env,
        ARGOCD_SERVER_URL: origin,
        ARGOCD_TOKEN: "test-token",
        ARGOCD_POLL_INTERVAL_MS: "10",
      },
    },
  );
}

test("sync-managed asks ArgoCD to retry its own failed operation and accepts the retried success", async () => {
  const { server, posted } = serveRetriedSync((operation) => ({
    phase: "Succeeded",
    message: "successfully synced (all tasks run)",
    retryCount: 1,
    operation,
  }));
  try {
    const { exitCode, stdout, stderr } = await runOwnedSyncManaged(
      server.url.origin,
    );

    expect(stderr).toBe("");
    expect(exitCode).toBe(0);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ retryStrategy: MANAGED_SYNC.retry });
    expect(stdout).toContain("synced: worker");
  } finally {
    await server.stop(true);
  }
});

test("sync-managed still fails once ArgoCD's retries are exhausted", async () => {
  const { server, posted } = serveRetriedSync((operation) => ({
    phase: "Failed",
    message: `${DISCOVERY_FAILURE} (retried 3 times).`,
    retryCount: 3,
    operation,
  }));
  try {
    const { exitCode, stderr } = await runOwnedSyncManaged(server.url.origin);

    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("Sync operation Failed for worker");
    expect(stderr).toContain("(retried 3 times)");
    expect(posted).toHaveLength(1);
  } finally {
    await server.stop(true);
  }
});

// The rendered manifest and the live inventory can each legitimately omit the
// namespace for the same object, so a missing one on either side is a wildcard.
// Two concrete, different namespaces are a real disagreement — and used to be
// the quietest possible outcome, because no match meant no `targetState`, and a
// resource without a target is skipped by the immutable checks entirely.
function serveNamespaceScopedPreflight(options: {
  readonly liveNamespace?: string;
  readonly renderedNamespace?: string;
}) {
  return serveWorkerPreflight({
    managedResources: [
      workerDeploymentManagedResource({
        ...(options.liveNamespace === undefined
          ? {}
          : { namespace: options.liveNamespace }),
        targetApp: "worker",
      }),
    ],
    manifests: [
      JSON.stringify({
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: {
          name: "worker",
          ...(options.renderedNamespace === undefined
            ? {}
            : { namespace: options.renderedNamespace }),
        },
        spec: { selector: { matchLabels: { app: "api" } } },
      }),
    ],
  });
}

for (const scenario of [
  {
    name: "the live inventory omits the namespace the rendering declares",
    liveNamespace: undefined,
    renderedNamespace: "worker",
    error: "apps/Deployment _cluster/worker changes immutable /spec/selector",
  },
  {
    name: "the rendering declares a different namespace",
    liveNamespace: "worker",
    renderedNamespace: "other",
    error: "but rendered it in other",
  },
]) {
  test(`sync-managed preflight refuses to skip when ${scenario.name}`, async () => {
    const { server, syncPosts } = serveNamespaceScopedPreflight(scenario);
    try {
      const { exitCode, stderr } = await runSyncManaged(
        server.url.origin,
        "2.0.0-43",
      );

      expect(exitCode).not.toBe(0);
      expect(stderr).toContain(scenario.error);
      expect(syncPosts()).toBe(0);
    } finally {
      await server.stop(true);
    }
  });
}
