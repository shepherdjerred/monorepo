import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";

/** Execute a real CLI test command while draining both output streams. */
export async function runArgocdCommand(
  command: string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
) {
  const child = Bun.spawn(command, {
    ...options,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

export const SyncInfoEntrySchema = z.discriminatedUnion("name", [
  z.object({
    name: z.literal("ci.sjer.red/request-id"),
    value: z.uuid(),
  }),
  z.object({
    name: z.literal("ci.sjer.red/operation-id"),
    value: z.uuid(),
  }),
  z.object({
    name: z.literal("ci.sjer.red/revision"),
    value: z.string(),
  }),
  z.object({
    name: z.literal("ci.sjer.red/release-phase"),
    value: z.enum(["stage", "batch", "prune", "child"]),
  }),
  z.object({
    name: z.literal("ci.sjer.red/prune-candidates"),
    value: z.string(),
  }),
]);

export const SyncRequestSchema = z.object({
  infos: z.array(SyncInfoEntrySchema),
  manifests: z.array(z.string()).optional(),
  revision: z.string().optional(),
  resources: z.array(
    z.object({
      group: z.string(),
      kind: z.string(),
      name: z.string(),
      // Preserve selectors exactly so tests catch a namespace on a cluster
      // resource instead of silently stripping it from the observed request.
      namespace: z.string().optional(),
    }),
  ),
});

export const RootSyncRequestSchema = z.object({
  infos: z.array(SyncInfoEntrySchema),
  prune: z.boolean(),
  revision: z.string().optional(),
  source: z
    .object({
      chart: z.string(),
      repoURL: z.string(),
      targetRevision: z.string(),
    })
    .optional(),
  syncOptions: z.array(z.string()).optional(),
});

export function operationForRootSyncRequest(
  request: unknown,
): Record<string, unknown> {
  const syncRequest = RootSyncRequestSchema.parse(request);
  return {
    info: syncRequest.infos,
    initiatedBy: { username: "woodpecker" },
    sync: {
      prune: syncRequest.prune,
      ...(syncRequest.revision === undefined
        ? {}
        : { revision: syncRequest.revision }),
      ...(syncRequest.source === undefined
        ? {}
        : { source: syncRequest.source }),
      ...(syncRequest.syncOptions === undefined
        ? {}
        : { syncOptions: syncRequest.syncOptions }),
    },
  };
}

export function operationResponseForRootSync(request: unknown): unknown {
  return { operation: operationForRootSyncRequest(request) };
}

export function operationForSyncRequest(
  request: unknown,
): Record<string, unknown> {
  const syncRequest = SyncRequestSchema.parse(request);
  return {
    info: syncRequest.infos,
    initiatedBy: { username: "woodpecker" },
    sync: {
      ...(syncRequest.manifests === undefined
        ? {}
        : { manifests: syncRequest.manifests }),
      resources: syncRequest.resources,
    },
  };
}

export type SyncRequest = z.infer<typeof SyncRequestSchema>;

export const WorkerApplicationResource = {
  group: "argoproj.io",
  kind: "Application",
  name: "worker",
};

export const StagedRepositoryApplication = JSON.stringify({
  apiVersion: "argoproj.io/v1alpha1",
  kind: "Application",
  metadata: { name: "worker" },
  spec: {
    source: {
      repoURL: "https://charts.tailnet-1a49.ts.net",
      chart: "worker",
      targetRevision: "2.0.0-43",
    },
    syncPolicy: {
      automated: { enabled: false, prune: true, selfHeal: true },
    },
  },
});

export function stagedAdmissionPolicy(namespace?: string): string {
  return JSON.stringify({
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicy",
    metadata: {
      name: "pvc-backup-policy.sjer.red",
      ...(namespace === undefined ? {} : { namespace }),
      annotations: { "argocd.argoproj.io/sync-wave": "1" },
    },
    spec: { failurePolicy: "Fail" },
  });
}

export function serveFakeArgo(
  handler: (request: Request, url: URL) => Response | Promise<Response>,
) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      return handler(request, new URL(request.url));
    },
  });
}

export function serveAppsReleaseRoutes(
  request: Request,
  url: URL,
  options: {
    readonly version: string;
    readonly manifests?: readonly string[];
    readonly onManifestsRequest?: (revision: string | null) => void;
  },
): Response | null {
  if (url.pathname === "/api/charts/apps") {
    return Response.json([
      {
        version: options.version,
        urls: [`charts/apps-${options.version}.tgz`],
        digest: "a".repeat(64),
      },
    ]);
  }
  if (
    options.manifests !== undefined &&
    request.method === "GET" &&
    url.pathname === "/api/v1/applications/apps/manifests"
  ) {
    options.onManifestsRequest?.(url.searchParams.get("revision"));
    return Response.json({ manifests: options.manifests });
  }
  return null;
}

export async function withExpectedInventory<T>(
  prefix: string,
  expected: readonly Record<string, unknown>[],
  run: (expectedPath: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  const expectedPath = path.join(directory, "expected.json");
  await Bun.write(expectedPath, JSON.stringify(expected));
  try {
    return await run(expectedPath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export type WorkerPreflightOptions = {
  readonly managedResources: readonly Record<string, unknown>[];
  readonly manifests?: readonly string[];
  readonly onManifestsRevision?: (revision: string | null) => void;
  readonly onResource?: (url: URL) => Response;
  readonly onSync?: (request: Request) => Response | Promise<Response>;
  readonly onApplicationGet?: () => Response;
};

function handleWorkerPreflightGet(
  url: URL,
  options: WorkerPreflightOptions,
): Response | null {
  if (
    url.pathname === "/api/v1/applications/worker" &&
    url.searchParams.get("refresh") === "hard"
  ) {
    return Response.json({ status: {} });
  }
  if (url.pathname === "/api/v1/applications/worker/managed-resources") {
    return Response.json({ items: options.managedResources });
  }
  if (
    options.manifests !== undefined &&
    url.pathname === "/api/v1/applications/worker/manifests"
  ) {
    options.onManifestsRevision?.(url.searchParams.get("revision"));
    return Response.json({ manifests: options.manifests });
  }
  if (
    options.onResource !== undefined &&
    url.pathname === "/api/v1/applications/worker/resource"
  ) {
    return options.onResource(url);
  }
  if (
    options.onApplicationGet !== undefined &&
    url.pathname === "/api/v1/applications/worker"
  ) {
    return options.onApplicationGet();
  }
  return null;
}

export function serveWorkerPreflight(options: WorkerPreflightOptions) {
  let syncPosts = 0;
  const server = serveFakeArgo(async (request, url) => {
    if (request.method === "GET") {
      const response = handleWorkerPreflightGet(url, options);
      if (response !== null) return response;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/v1/applications/worker/sync"
    ) {
      syncPosts += 1;
      if (options.onSync !== undefined) {
        return await options.onSync(request);
      }
    }
    return new Response("not found", { status: 404 });
  });
  return { server, syncPosts: () => syncPosts };
}

/** A resource the requested revision introduces, absent from `managed-resources`. */
export type IntroducedResource = {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace: string;
};

const DEFAULT_INTRODUCED_RESOURCE: IntroducedResource = {
  apiVersion: "batch/v1",
  kind: "Job",
  name: "index-init",
  namespace: "worker",
};

/**
 * Fake ArgoCD for the apply-safety preflight's introduced-resource lookup.
 *
 * The requested revision declares one resource that `managed-resources` does
 * not know about, so the preflight reads its live state directly and the caller
 * chooses what the resource endpoint answers. Lives here rather than in a test
 * file so the contract tests and the sync-managed tests drive one shared fake —
 * the bug this covers survived precisely because separate fakes each encoded
 * the same wrong belief about that endpoint.
 */
export function serveIntroducedResourceLookup(options: {
  readonly response: { readonly status: number; readonly body: unknown };
  readonly resource?: IntroducedResource;
}) {
  const resource = options.resource ?? DEFAULT_INTRODUCED_RESOURCE;
  const resourceQueries: string[] = [];
  let requestedOperation: Record<string, unknown> | undefined;
  const { server, syncPosts } = serveWorkerPreflight({
    managedResources: [],
    manifests: [
      JSON.stringify({
        apiVersion: resource.apiVersion,
        kind: resource.kind,
        metadata: { name: resource.name, namespace: resource.namespace },
        spec: { template: { spec: { containers: [] } } },
      }),
    ],
    onResource(url) {
      resourceQueries.push(url.search);
      return Response.json(options.response.body, {
        status: options.response.status,
      });
    },
    async onSync(request) {
      requestedOperation = operationForRootSyncRequest(await request.json());
      return Response.json({ operation: requestedOperation });
    },
    onApplicationGet() {
      return Response.json({
        status: {
          sync: { revision: "2.0.0-43", status: "Synced" },
          health: { status: "Healthy" },
          operationState: {
            phase: "Succeeded",
            startedAt: new Date().toISOString(),
            operation: requestedOperation,
          },
        },
      });
    },
  });
  return { server, syncPosts, resourceQueries };
}
