import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  SELECTED_PRUNE_FLAG,
  SELECTED_PRUNE_LIMIT,
  parseSelectedPrunes,
} from "homelab/scripts/argocd/argocd-selected-prunes.ts";
import { runArgocdCommand } from "@shepherdjerred/homelab/cdk8s/src/argocd-script-support.ts";

const homelabRoot = new URL("../../../../", import.meta.url).pathname;
const revision = "2.0.0-42";
const requestId = "11111111-1111-4111-8111-111111111111";
const fullSyncOperation = "22222222-2222-4222-8222-222222222222";
const head = "/api/v1/applications/worker";

const selected = [
  { group: "apps", kind: "Deployment", name: "old-host", uid: "uid-1" },
  { group: "", kind: "ServiceAccount", name: "old-host", uid: "uid-2" },
].map((resource) => ({ ...resource, namespace: "worker" }));

type Managed = {
  group: string;
  kind: string;
  namespace: string;
  name: string;
  liveState: string;
  targetState?: string;
};

function live(resource: (typeof selected)[number]): Managed {
  const { uid, ...identity } = resource;
  return {
    ...identity,
    liveState: JSON.stringify({
      metadata: {
        uid,
        annotations: {
          "argocd.argoproj.io/tracking-id": `worker:${identity.group}/${identity.kind}:worker/${identity.name}`,
        },
      },
    }),
  };
}

const unrelated = live({
  group: "onepassword.com",
  kind: "OnePasswordItem",
  namespace: "worker",
  name: "retired-credential",
  uid: "uid-unrelated",
});

const SyncRequest = z.object({
  revision: z.string(),
  prune: z.boolean(),
  infos: z.array(z.object({ name: z.string(), value: z.string() })),
  resources: z.array(z.record(z.string(), z.string())).optional(),
});

/** An Argo whose last operation is this request's own full sync. */
function serveArgo(options: {
  managed?: Managed[];
  manifests?: string[];
  running?: boolean;
  /** Per-resource result statuses the prune operation reports. */
  results?: string[];
}) {
  const posts: z.infer<typeof SyncRequest>[] = [];
  const managed = options.managed ?? [
    unrelated,
    ...selected.map((resource) => live(resource)),
  ];
  const full = {
    info: [
      { name: "ci.sjer.red/request-id", value: requestId },
      { name: "ci.sjer.red/operation-id", value: fullSyncOperation },
    ],
    sync: { revision },
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === `${head}/managed-resources`)
        return Response.json({ items: managed });
      if (pathname === `${head}/manifests`)
        return Response.json({ manifests: options.manifests ?? [] });
      if (pathname === `${head}/sync`) {
        const body = SyncRequest.parse(await request.json());
        posts.push(body);
        return Response.json({
          operation: {
            info: body.infos,
            sync: { revision: body.revision, prune: body.prune },
          },
        });
      }
      const posted = posts.at(-1);
      return Response.json({
        metadata: { name: "worker", uid: "application-uid" },
        spec: {
          source: {
            repoURL: "https://charts.tailnet-1a49.ts.net",
            chart: "worker",
            targetRevision: revision,
          },
          destination: { namespace: "worker" },
        },
        ...(options.running === true
          ? {
              operation: {
                info: [
                  {
                    name: "ci.sjer.red/request-id",
                    value: "33333333-3333-4333-8333-333333333333",
                  },
                  {
                    name: "ci.sjer.red/operation-id",
                    value: "44444444-4444-4444-8444-444444444444",
                  },
                ],
                sync: { revision },
              },
            }
          : {}),
        status: {
          sync: { status: "OutOfSync", revision },
          health: { status: "Healthy" },
          operationState: {
            phase: "Succeeded",
            operation:
              posted === undefined
                ? full
                : {
                    info: posted.infos,
                    sync: { revision, prune: posted.prune },
                  },
            syncResult: {
              revision,
              resources: selected.map(({ group, kind, name }, index) => ({
                group,
                kind,
                name,
                status: options.results?.[index] ?? "Pruned",
              })),
            },
          },
        },
      });
    },
  });
  return { server, posts };
}

async function run(origin: string, args: string[]) {
  return await runArgocdCommand(
    ["bun", "run", "./scripts/argocd/argocd.ts", "sync-managed", ...args],
    {
      cwd: homelabRoot,
      env: {
        PATH: Bun.env["PATH"],
        ARGOCD_SERVER_URL: origin,
        ARGOCD_TOKEN: "test-token",
        ARGOCD_POLL_INTERVAL_MS: "10",
      },
    },
  );
}

const selection = [
  "worker",
  "--revision",
  revision,
  "--request-id",
  requestId,
  SELECTED_PRUNE_FLAG,
  JSON.stringify(selected),
  "--timeout",
  "5",
];

describe("sync-managed --prune-selected", () => {
  test("prunes exactly the selection under the same request as the full sync before it", async () => {
    const { server, posts } = serveArgo({});
    try {
      const result = await run(server.url.origin, selection);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({
        revision,
        prune: true,
        resources: selected.map(({ group, kind, name, namespace }) => ({
          group,
          kind,
          name,
          namespace,
        })),
      });
      expect(JSON.stringify(posts[0])).not.toContain("retired-credential");
      const info = new Map(
        posts[0]?.infos.map(({ name, value }) => [name, value]),
      );
      expect(info.get("ci.sjer.red/request-id")).toBe(requestId);
      expect(info.get("ci.sjer.red/operation-id")).not.toBe(fullSyncOperation);
    } finally {
      await server.stop(true);
    }
  });

  const [deployment, account] = selected.map((resource) => live(resource));
  if (deployment === undefined || account === undefined)
    throw new Error("The selection fixture has two objects");
  test.each([
    {
      label: "an object was replaced under a new UID",
      managed: [
        deployment,
        { ...account, liveState: account.liveState.replace("uid-2", "uid-9") },
      ],
      message: "changed after its proof",
    },
    {
      label: "an object is tracked by another Application",
      managed: [
        deployment,
        { ...account, liveState: account.liveState.replace("worker:", "x:") },
      ],
      message: "changed after its proof",
    },
    {
      label: "an object is gone",
      managed: [deployment],
      message: "is not one managed resource",
    },
    {
      label: "the exact revision renders an object",
      manifests: [
        JSON.stringify({
          apiVersion: "v1",
          kind: "ServiceAccount",
          metadata: { name: "old-host" },
        }),
      ],
      message: "is still rendered",
    },
    {
      label: "another operation is running",
      running: true,
      message: "Refusing to replace active worker operation",
    },
  ])("refuses before any request when $label", async (scenario) => {
    const { server, posts } = serveArgo(scenario);
    try {
      const result = await run(server.url.origin, selection);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(scenario.message);
      expect(posts).toEqual([]);
    } finally {
      await server.stop(true);
    }
  });

  test("fails when Argo reports a selected object unpruned", async () => {
    const { server } = serveArgo({ results: ["Pruned", "PruneSkipped"] });
    try {
      const result = await run(server.url.origin, selection);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("unapplied pruned resources");
    } finally {
      await server.stop(true);
    }
  });

  test.each([
    ["the root Application", ["apps", ...selection.slice(1)]],
    ["a full prune", [...selection, "--prune"]],
    ["early termination", [...selection, "--terminate-after-applied"]],
    [
      "no request identity",
      ["worker", "--revision", revision, ...selection.slice(5)],
    ],
  ])("rejects %s", async (_label, args) => {
    const { server, posts } = serveArgo({});
    try {
      const result = await run(server.url.origin, args);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`${SELECTED_PRUNE_FLAG} requires`);
      expect(posts).toEqual([]);
    } finally {
      await server.stop(true);
    }
  });

  test("accepts only a bounded, unambiguous, namespaced selection", () => {
    const one = selected[0];
    if (one === undefined) throw new Error("The selection fixture is empty");
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...one,
        name: `host-${index.toString()}`,
      }));
    expect(
      parseSelectedPrunes(JSON.stringify(many(SELECTED_PRUNE_LIMIT))),
    ).toHaveLength(SELECTED_PRUNE_LIMIT);
    for (const invalid of [
      [],
      many(SELECTED_PRUNE_LIMIT + 1),
      [one, one],
      [{ ...one, kind: "Application" }],
      [{ ...one, namespace: "" }],
      [{ ...one, uid: "" }],
    ])
      expect(() => parseSelectedPrunes(JSON.stringify(invalid))).toThrow();
  });
});
