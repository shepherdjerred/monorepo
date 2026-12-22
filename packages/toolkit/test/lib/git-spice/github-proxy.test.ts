import { mkdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  finalizeGitHubProxyOutcome,
  shouldStartGitHubProxy,
  startGitHubProxy,
  withGitHubProxy,
} from "#lib/git-spice/github-proxy.ts";
import { runGitSpice } from "#lib/git-spice/run.ts";
import {
  findBranchesByPrGqlIds,
  readSpiceBranches,
} from "#lib/git-spice/spice-state.ts";
import {
  registerTempDirs,
  runGitSync,
  seedSpiceDataRef,
} from "./spice-test-harness.ts";

const { makeTempDir, installGitSpiceShim } = registerTempDirs();

function inputToUrlString(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.toString() : input.url;
}

function decodeBodyText(body: RequestInit["body"]): string {
  if (body instanceof Uint8Array) {
    return new TextDecoder().decode(body);
  }
  return typeof body === "string" ? body : "";
}

const GraphqlIdsBodySchema = z.looseObject({
  query: z.string(),
  variables: z
    .looseObject({
      ids: z.array(z.string()).optional(),
    })
    .optional(),
});

describe("github-proxy routing and batching", () => {
  test("forwards /v3/* and POST /graphql while preserving Authorization", async () => {
    const received: {
      url: string;
      method: string;
      auth: string | null;
      body: string;
    }[] = [];

    const proxy = startGitHubProxy({
      upstreamBaseUrl: "https://upstream.example",
      retryDelaysMs: [1, 1],
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        received.push({
          url: inputToUrlString(input),
          method: init?.method ?? "GET",
          auth: headers.get("authorization"),
          body: decodeBodyText(init?.body),
        });
        return Response.json(
          { ok: true },
          { headers: { "content-encoding": "gzip" } },
        );
      },
    });

    try {
      const restRes = await fetch(
        `${proxy.url}/v3/repos/owner/repo/pulls/42?state=open`,
        { headers: { Authorization: "Bearer synthetic-token" } },
      );
      expect(restRes.status).toBe(200);
      expect(restRes.headers.get("content-encoding")).toBeNull();
      expect(await restRes.json()).toEqual({ ok: true });

      const gqlRes = await fetch(`${proxy.url}/graphql`, {
        method: "POST",
        headers: {
          Authorization: "Bearer synthetic-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query: "query { viewer { login } }" }),
      });
      expect(gqlRes.status).toBe(200);

      expect(received).toEqual([
        {
          url: "https://upstream.example/repos/owner/repo/pulls/42?state=open",
          method: "GET",
          auth: "Bearer synthetic-token",
          body: "",
        },
        {
          url: "https://upstream.example/graphql",
          method: "POST",
          auth: "Bearer synthetic-token",
          body: JSON.stringify({ query: "query { viewer { login } }" }),
        },
      ]);
    } finally {
      await proxy.stop();
    }
  });

  test("chunks nodes(ids:) > 100 into batches of 100 in exact order and fails repo sync on chunk error (AI-12)", async () => {
    const seenBatchSizes: number[] = [];
    const totalIds = 245;
    const allIds = Array.from(
      { length: totalIds },
      (_, idx) => `PR_node_${String(idx)}`,
    );

    const proxy = startGitHubProxy({
      upstreamBaseUrl: "https://upstream.example",
      retryDelaysMs: [1, 1],
      fetchImpl: async (_input, init) => {
        const parsed = GraphqlIdsBodySchema.parse(
          JSON.parse(decodeBodyText(init?.body)),
        );
        const chunkIds = parsed.variables?.ids ?? [];
        seenBatchSizes.push(chunkIds.length);
        return Response.json({
          data: {
            nodes: chunkIds.map((id) => ({
              id,
              state: "OPEN",
              headRefOid: `oid-${id}`,
            })),
          },
        });
      },
    });

    try {
      const response = await fetch(`${proxy.url}/graphql`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query:
            "query($ids:[ID!]!){nodes(ids: $ids){... on PullRequest{id,state,headRefOid}}}",
          variables: { ids: allIds },
        }),
      });
      expect(response.status).toBe(200);
      expect(seenBatchSizes).toEqual([100, 100, 45]);
      const payload = z
        .object({
          data: z.object({
            nodes: z.array(
              z.object({
                id: z.string(),
                state: z.string(),
                headRefOid: z.string(),
              }),
            ),
          }),
        })
        .parse(await response.json());
      expect(payload.data.nodes).toHaveLength(totalIds);
      expect(payload.data.nodes.map((node) => node.id)).toEqual(allIds);
      expect(proxy.state.batchFailed).toBe(false);
    } finally {
      await proxy.stop();
    }

    let callCount = 0;
    const failingProxy = startGitHubProxy({
      upstreamBaseUrl: "https://upstream.example",
      retryDelaysMs: [1, 1],
      fetchImpl: async (_input, init) => {
        callCount += 1;
        const parsed = GraphqlIdsBodySchema.parse(
          JSON.parse(decodeBodyText(init?.body)),
        );
        if (callCount > 1) {
          return new Response("Internal Server Error", { status: 500 });
        }
        return Response.json({
          data: {
            nodes: (parsed.variables?.ids ?? []).map(() => ({
              state: "OPEN",
              headRefOid: "abc",
            })),
          },
        });
      },
    });

    try {
      const res = await fetch(`${failingProxy.url}/graphql`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query:
            "query($ids:[ID!]!){nodes(ids:$ids){... on PullRequest{state,headRefOid}}}",
          variables: { ids: allIds },
        }),
      });
      expect(res.status).toBe(500);
      expect(failingProxy.state.batchFailed).toBe(true);

      const exit = await finalizeGitHubProxyOutcome({
        args: ["rs"],
        cwd: process.cwd(),
        env: {},
        exitCode: 0,
        state: failingProxy.state,
      });
      expect(exit).toBe(1);
    } finally {
      await failingProxy.stop();
    }
  });
});

async function seedRepoWithMissingAndMergedPrs(root: string): Promise<{
  repo: string;
  mainSha: string;
  featMergedSha: string;
}> {
  const remote = path.join(root, "remote.git");
  const repo = path.join(root, "repo");
  runGitSync(["init", "--bare", "-b", "main", remote], root);
  runGitSync(["clone", remote, repo], root);
  runGitSync(["config", "user.name", "Test"], repo);
  runGitSync(["config", "user.email", "test@example.com"], repo);
  runGitSync(
    [
      "remote",
      "set-url",
      "origin",
      "https://github.com/shepherdjerred/monorepo.git",
    ],
    repo,
  );
  runGitSync(
    [
      "config",
      `url.${remote}.insteadOf`,
      "https://github.com/shepherdjerred/monorepo.git",
    ],
    repo,
  );
  await Bun.write(path.join(repo, "file.txt"), "init\n");
  runGitSync(["add", "file.txt"], repo);
  runGitSync(["commit", "-m", "init"], repo);
  runGitSync(["push", "-u", "origin", "main"], repo);
  const mainSha = runGitSync(["rev-parse", "main"], repo);

  runGitSync(["checkout", "-b", "stale/missing-pr"], repo);
  await Bun.write(path.join(repo, "stale.txt"), "stale\n");
  runGitSync(["add", "stale.txt"], repo);
  runGitSync(["commit", "-m", "stale"], repo);

  runGitSync(["checkout", "-b", "feat/merged-pr", "main"], repo);
  await Bun.write(path.join(repo, "merged.txt"), "merged\n");
  runGitSync(["add", "merged.txt"], repo);
  runGitSync(["commit", "-m", "merged"], repo);
  const featMergedSha = runGitSync(["rev-parse", "feat/merged-pr"], repo);
  runGitSync(["checkout", "main"], repo);

  const branches: Record<string, Record<string, unknown>> = {
    "stale/missing-pr": {
      base: { name: "main", hash: mainSha },
      change: { github: { pr: { number: 3351, gqlID: "PR_missing_3351" } } },
    },
    "feat/merged-pr": {
      base: { name: "main", hash: mainSha },
      change: { github: { pr: { number: 3352, gqlID: "PR_merged_3352" } } },
    },
  };
  const refLines: string[] = [];
  for (let i = 0; i < 105; i += 1) {
    const name = `extra-${String(i)}`;
    refLines.push(`create refs/heads/${name} ${mainSha}`);
    branches[name] = {
      base: { name: "main", hash: mainSha },
      change: {
        github: { pr: { number: 4000 + i, gqlID: `PR_extra_${String(i)}` } },
      },
    };
  }
  const updateRes = Bun.spawnSync(["git", "update-ref", "--stdin"], {
    cwd: repo,
    env: Bun.env,
    stdin: new TextEncoder().encode(`${refLines.join("\n")}\n`),
    windowsHide: true,
  });
  expect(updateRes.exitCode).toBe(0);
  await seedSpiceDataRef(repo, { trunk: "main", remote: "origin" }, branches, {
    makeTempDir,
  });
  return { repo, mainSha, featMergedSha };
}

describe("github-proxy NOT_FOUND, retries, and configuration", () => {
  test("rewrites NOT_FOUND nodes, reports branch + PR warning from refs/spice/data, exits 1 on repo sync and 0 on merge (AI-103)", async () => {
    const root = await makeTempDir("toolkit-spice-ai103-");
    const shimEnv = await installGitSpiceShim(Bun.env);
    const { repo, mainSha, featMergedSha } =
      await seedRepoWithMissingAndMergedPrs(root);

    const spiceMap = await readSpiceBranches(repo, shimEnv);
    expect(spiceMap.get("stale/missing-pr")?.prNumber).toBe(3351);
    const matched = await findBranchesByPrGqlIds(
      repo,
      ["PR_missing_3351"],
      shimEnv,
    );
    expect(matched).toEqual([
      { gqlId: "PR_missing_3351", branch: "stale/missing-pr", prNumber: 3351 },
    ]);

    const seenBatches: number[] = [];
    const warnings: string[] = [];
    const syncExit = await runGitSpice(
      ["repo", "sync"],
      { ...shimEnv, GH_TOKEN: "synthetic-token" },
      {
        cwd: repo,
        stdin: "ignore",
        writeStderr: (line) => warnings.push(line),
        proxyOptions: {
          upstreamBaseUrl: "https://upstream.example",
          retryDelaysMs: [1, 1],
          fetchImpl: async (_input, init) => {
            const payload = GraphqlIdsBodySchema.parse(
              JSON.parse(decodeBodyText(init?.body)),
            );
            const ids = payload.variables?.ids;
            if (Array.isArray(ids)) {
              seenBatches.push(ids.length);
              const errors: unknown[] = [];
              const nodes = ids.map((id, idx) => {
                if (id === "PR_missing_3351") {
                  errors.push({
                    type: "NOT_FOUND",
                    path: ["nodes", idx],
                    message: `Could not resolve to a node with the global id of '${id}'.`,
                  });
                  return null;
                }
                return id === "PR_merged_3352"
                  ? { state: "MERGED", headRefOid: featMergedSha }
                  : { state: "OPEN", headRefOid: mainSha };
              });
              return Response.json({
                data: { nodes },
                ...(errors.length > 0 ? { errors } : {}),
              });
            }
            return Response.json({ data: { repository: { id: "R_1" } } });
          },
        },
      },
    );

    expect(seenBatches).toEqual([100, 7]);
    expect(syncExit).toBe(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("PR #3351");
    expect(warnings[0]).toContain("stale/missing-pr");
    expect(warnings[0]).toContain(
      "toolkit spice branch untrack stale/missing-pr",
    );

    const afterBranches = await readSpiceBranches(repo, Bun.env);
    expect(afterBranches.has("stale/missing-pr")).toBe(true);
    expect(afterBranches.has("feat/merged-pr")).toBe(false);

    const mergeWarnings: string[] = [];
    const mergeExit = await finalizeGitHubProxyOutcome({
      args: ["branch", "merge"],
      cwd: repo,
      env: Bun.env,
      exitCode: 0,
      state: {
        batchFailed: false,
        missingGqlIds: new Set(["PR_missing_3351"]),
      },
      writeStderr: (line) => mergeWarnings.push(line),
    });
    expect(mergeExit).toBe(0);
    expect(mergeWarnings[0]).toContain("stale/missing-pr");
  }, 25_000);

  test("handles GraphQL error entries with path: null while still stripping NOT_FOUND nodes", async () => {
    const proxy = startGitHubProxy({
      upstreamBaseUrl: "https://upstream.example",
      retryDelaysMs: [1, 1],
      fetchImpl: async () =>
        Response.json({
          data: {
            nodes: [null, { state: "OPEN", headRefOid: "abc" }],
          },
          errors: [
            {
              type: "NOT_FOUND",
              path: ["nodes", 0],
              message:
                "Could not resolve to a node with the global id of 'PR_missing'.",
            },
            {
              type: "FORBIDDEN",
              path: null,
              message: "Resource not accessible by integration",
            },
          ],
        }),
    });

    try {
      const response = await fetch(`${proxy.url}/graphql`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query:
            "query($ids:[ID!]!){nodes(ids:$ids){... on PullRequest{state,headRefOid}}}",
          variables: { ids: ["PR_missing", "PR_ok"] },
        }),
      });
      expect(response.status).toBe(200);
      expect(proxy.state.batchFailed).toBe(true);
      expect([...proxy.state.missingGqlIds]).toEqual(["PR_missing"]);
      const payload = z
        .object({
          data: z.object({
            nodes: z.array(z.object({ state: z.string() })),
          }),
          errors: z.array(
            z.object({
              type: z.string().optional(),
              path: z
                .array(z.union([z.string(), z.number()]))
                .nullable()
                .optional(),
              message: z.string().optional(),
            }),
          ),
        })
        .parse(await response.json());
      expect(payload.errors).toEqual([
        {
          type: "FORBIDDEN",
          path: null,
          message: "Resource not accessible by integration",
        },
      ]);
      expect(payload.data.nodes[0]?.state).toBe("OPEN");
    } finally {
      await proxy.stop();
    }
  });
});

describe("github-proxy retries and configuration", () => {
  test("retries transient failures only for read-only REST and GraphQL queries, never mutations or REST writes (AI-155)", async () => {
    const delays: number[] = [];
    let queryAttempts = 0;
    let getAttempts = 0;
    let mutationAttempts = 0;
    let putAttempts = 0;

    const proxy = startGitHubProxy({
      upstreamBaseUrl: "https://upstream.example",
      retryDelaysMs: [300, 1000],
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
      fetchImpl: async (input, init) => {
        const url = new URL(inputToUrlString(input));
        const method = init?.method ?? "GET";
        if (url.pathname === "/graphql") {
          const parsed = GraphqlIdsBodySchema.parse(
            JSON.parse(decodeBodyText(init?.body)),
          );
          if (parsed.query.includes("mutation")) {
            mutationAttempts += 1;
            throw Object.assign(new Error("read ECONNRESET"), {
              code: "ECONNRESET",
            });
          }
          queryAttempts += 1;
          if (queryAttempts === 1) {
            throw new Error("read: connection reset by peer");
          }
          return queryAttempts === 2
            ? new Response("Bad Gateway", { status: 502 })
            : Response.json({ data: { viewer: { login: "octocat" } } });
        }

        if (method === "GET") {
          getAttempts += 1;
          if (getAttempts === 1) {
            throw new Error("The socket connection was closed unexpectedly");
          }
          return getAttempts === 2
            ? new Response("Service Unavailable", { status: 503 })
            : Response.json({ merged: true });
        }

        putAttempts += 1;
        return new Response("Gateway Timeout", { status: 504 });
      },
    });

    try {
      const gqlQueryRes = await fetch(`${proxy.url}/graphql`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: "# leading comment\n  { viewer { login } }",
        }),
      });
      expect(gqlQueryRes.status).toBe(200);
      expect(queryAttempts).toBe(3);

      const getRes = await fetch(`${proxy.url}/v3/repos/o/r/pulls/1`);
      expect(getRes.status).toBe(200);
      expect(getAttempts).toBe(3);

      const mutationRes = await fetch(`${proxy.url}/graphql`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query:
            "mutation($input:MergePullRequestInput!){mergePullRequest(input:$input){pullRequest{id}}}",
        }),
      });
      expect(mutationRes.status).toBe(502);
      expect(mutationAttempts).toBe(1);

      const putRes = await fetch(`${proxy.url}/v3/repos/o/r/pulls/1/merge`, {
        method: "PUT",
        body: JSON.stringify({ merge_method: "squash" }),
      });
      expect(putRes.status).toBe(504);
      expect(putAttempts).toBe(1);

      expect(delays).toEqual([300, 1000, 300, 1000]);
    } finally {
      await proxy.stop();
    }
  });

  test("honors explicit GITHUB_API_URL, --github-api-url, spice.forge.github.apiUrl, and resolves relative -C once", async () => {
    const parent = await makeTempDir("toolkit-spice-cfg-");
    const dir = path.join(parent, "repo");
    await mkdir(dir, { recursive: true });
    runGitSync(["init", "-b", "main"], dir);

    expect(await shouldStartGitHubProxy(["rs"], dir, {})).toBe(true);
    expect(
      await shouldStartGitHubProxy(["rs"], dir, {
        GITHUB_API_URL: "https://ghe.example/api/v3",
      }),
    ).toBe(false);
    expect(
      await shouldStartGitHubProxy(
        ["--github-api-url=https://ghe.example/api/v3", "rs"],
        dir,
        {},
      ),
    ).toBe(false);

    runGitSync(
      ["config", "spice.forge.github.apiUrl", "https://ghe.example/api/v3"],
      dir,
    );
    expect(await shouldStartGitHubProxy(["rs"], dir, {})).toBe(false);
    expect(await shouldStartGitHubProxy(["-C", "repo", "rs"], parent, {})).toBe(
      false,
    );

    let receivedEnv: Record<string, string | undefined> = {};
    await withGitHubProxy(
      { args: ["-C", "repo", "rs"], cwd: parent, env: {} },
      async (env) => {
        receivedEnv = env;
        return 0;
      },
    );
    expect(receivedEnv["GITHUB_API_URL"]).toBeUndefined();
  });
});
