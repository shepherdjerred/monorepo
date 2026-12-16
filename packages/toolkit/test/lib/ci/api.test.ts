import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { GitHubRateLimitError } from "@shepherdjerred/code-review/github-request";
import {
  GitHubClient,
  isTransientGitHubTransportError,
} from "#lib/ci/github.ts";
import { capture, githubToken, tryGithubToken } from "#lib/ci/process.ts";
import {
  getWoodpeckerPipelineForCommit,
  getPipeline,
  nonWarningPipelineErrors,
  woodpeckerConfigFromEnv,
  loadWoodpeckerConfig,
  WoodpeckerPipelineSchema,
} from "#lib/woodpecker/ci.ts";
import { logExcerpt, pipelineDiagnostics } from "#lib/ci/diagnostics.ts";
import { diagnosticText } from "#lib/ci/output.ts";
import { ciCommand } from "#commands/ci.ts";
import { ciFixture, CI_HEAD } from "./fixtures.ts";

const config = {
  baseUrl: "https://woodpecker.sjer.red",
  token: "private-test-token",
  repoId: 1,
};
const json = (value: unknown) => Response.json(value);
const encode = (value: string, line: number) => ({
  data: Buffer.from(value).toString("base64"),
  line,
  type: 1,
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("Woodpecker accepts its nullable error list and rejects other malformed values", () => {
  const summary = { number: 7, commit: CI_HEAD, status: "success" };
  for (const errors of [
    undefined,
    null,
    [],
    [{ message: "pipeline failed" }],
  ]) {
    expect(
      WoodpeckerPipelineSchema.parse({ ...summary, errors }).errors,
    ).toEqual(errors);
  }
  for (const errors of ["failed", 0, {}]) {
    expect(() =>
      WoodpeckerPipelineSchema.parse({ ...summary, errors }),
    ).toThrow();
  }
});

test("a newly queued pipeline can have null errors without being ready", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      json({
        number: 7,
        commit: CI_HEAD,
        status: "pending",
        errors: null,
        workflows: [{ name: "verify", state: "pending" }],
      }),
    ),
  );
  const pipeline = await getPipeline(7, config);
  expect(pipeline.errors).toBeNull();
  expect(pipeline.status).toBe("pending");
  expect(pipeline.workflows[0]?.state).toBe("pending");
});

test("Woodpecker paginates and verifies PR identity, ignoring same-SHA push builds", async () => {
  const summary = {
    number: 7,
    commit: CI_HEAD,
    status: "success",
    event: "pull_request",
    ref: "refs/pull/99/head",
    branch: "feature",
  };
  const requests: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL) => {
      const url = new URL(input);
      requests.push(url);
      if (url.pathname.endsWith("/pipelines/7"))
        return json({ ...summary, workflows: [] });
      if (url.searchParams.get("event") === "pull_request_metadata")
        return json([]);
      if (url.searchParams.get("page") === "1")
        return json(
          Array.from({ length: 50 }, (_, index) => ({
            ...summary,
            number: 100 + index,
            event: "push",
            ref: "refs/heads/main",
          })),
        );
      return json([summary]);
    }),
  );
  const pipeline = await getWoodpeckerPipelineForCommit(CI_HEAD, config, 99);
  expect(pipeline?.number).toBe(7);
  expect(requests).toHaveLength(4);
  expect(requests[0]?.searchParams.get("event")).toBe("pull_request");
  expect(requests[0]?.searchParams.get("ref")).toBe("refs/pull/99/");
  expect(
    requests.some(
      (url) => url.searchParams.get("event") === "pull_request_metadata",
    ),
  ).toBe(true);
});

test("ready metadata supersedes an earlier draft on the same SHA without accepting unrelated metadata", async () => {
  const base = { commit: CI_HEAD, status: "success", ref: "refs/pull/99/head" };
  const draft = { ...base, number: 7, event: "pull_request", pr_draft: true };
  const ready = {
    ...base,
    number: 8,
    event: "pull_request_metadata",
    event_reason: ["ready_for_review"],
  };
  const titleEdit = { ...ready, number: 9, event_reason: ["edited"] };
  const contradictory = { ...ready, number: 10, pr_draft: true };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/pipelines/8"))
        return json({
          ...ready,
          workflows: [{ name: "ci-complete", state: "success" }],
        });
      return json(
        url.searchParams.get("event") === "pull_request"
          ? [draft]
          : [contradictory, titleEdit, ready],
      );
    }),
  );
  const result = await getWoodpeckerPipelineForCommit(CI_HEAD, config, 99);
  expect(result?.number).toBe(8);
  expect(result?.event).toBe("pull_request_metadata");
});

test("a newer draft push prevents falling back to older ready-event success", async () => {
  const base = { commit: CI_HEAD, status: "success", ref: "refs/pull/99/head" };
  const draft = { ...base, number: 9, event: "pull_request", pr_draft: true };
  const ready = {
    ...base,
    number: 8,
    event: "pull_request_metadata",
    event_reason: ["ready_for_review"],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/pipelines/9"))
        return json({
          ...draft,
          workflows: [{ name: "draft-preflight", state: "success" }],
        });
      return json(
        url.searchParams.get("event") === "pull_request" ? [draft] : [ready],
      );
    }),
  );
  const observed = await getWoodpeckerPipelineForCommit(CI_HEAD, config, 99);
  expect(observed?.number).toBe(9);
});

test("a pipeline detail response for another head is a contract error", async () => {
  const summary = {
    number: 7,
    commit: CI_HEAD,
    status: "success",
    event: "pull_request",
    ref: "refs/pull/99/head",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) =>
      json(
        url.pathname.endsWith("/7")
          ? { ...summary, commit: "wrong", workflows: [] }
          : [summary],
      ),
    ),
  );
  await expect(
    getWoodpeckerPipelineForCommit(CI_HEAD, config, 99),
  ).rejects.toThrow("does not match");
});

test("Woodpecker's null error list preserves failed workflow diagnostics", async () => {
  const pipeline = {
    number: 7,
    commit: CI_HEAD,
    status: "failure",
    errors: null,
    workflows: [
      {
        name: "images",
        state: "failure",
        children: [
          { id: 10, pid: 47, name: "images", state: "failure", exit_code: 1 },
        ],
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) =>
      json(
        url.pathname.includes("/logs/")
          ? [encode("Missing required smoke bootstrap credential", 1)]
          : pipeline,
      ),
    ),
  );
  const actual = await getPipeline(pipeline.number, config);
  expect(actual.number).toBe(pipeline.number);
  expect(actual.workflows).toEqual(pipeline.workflows);
  expect(actual.errors).toBeNull();
  const diagnostics = await pipelineDiagnostics(actual, config);
  expect(diagnostics[0]?.workflow).toBe("images");
  expect(diagnostics[0]?.logs).toContain(
    "Missing required smoke bootstrap credential",
  );
});

test("pipeline-level non-warning Woodpecker errors produce diagnostics when workflows list is empty", async () => {
  const pipeline = WoodpeckerPipelineSchema.parse({
    number: 17_341,
    commit: CI_HEAD,
    status: "error",
    workflows: [],
    errors: [
      {
        type: "generic",
        message: `could not load config from forge: token=${config.token}`,
        is_warning: false,
      },
      {
        type: "Warning",
        message: "ignored warning",
        is_warning: true,
      },
    ],
  });
  expect(nonWarningPipelineErrors(pipeline)).toEqual([
    {
      type: "generic",
      message: `could not load config from forge: token=${config.token}`,
    },
  ]);
  const diagnostics = await pipelineDiagnostics(pipeline, config);
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toMatchObject({
    workflow: "pipeline",
    step: null,
    stepId: null,
    exitCode: null,
    logs: "",
    command: "toolkit woodpecker pipeline show shepherdjerred/monorepo 17341",
  });
  const first = diagnostics[0];
  expect(first).toBeDefined();
  if (first === undefined) throw new Error("Expected diagnostic");
  expect(first.error).toContain("could not load config from forge");
  expect(first.error).not.toContain(config.token);
  const rendered = diagnosticText(first);
  expect(rendered).not.toContain("exit=null");
  expect(rendered).toContain("could not load config from forge");
});

test("ciCommand explain omits self-referential toolkit ci explain command and surfaces pipeline errors", async () => {
  vi.stubEnv("WOODPECKER_TOKEN", config.token);
  vi.stubEnv("WOODPECKER_URL", config.baseUrl);
  vi.stubEnv("WOODPECKER_REPO_ID", "1");
  vi.stubEnv("GH_TOKEN", "gh-test-token");
  vi.stubEnv("TRACKER_URL", "http://127.0.0.1:1");
  const erroredPipeline = {
    number: 17_341,
    commit: CI_HEAD,
    status: "error",
    event: "pull_request",
    ref: "refs/pull/99/head",
    workflows: [],
    errors: [
      {
        type: "generic",
        message: "could not load config from forge: connection refused",
        is_warning: false,
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = new URL(input);
      if (url.hostname === "127.0.0.1") {
        throw new Error("tracker offline");
      }
      if (url.pathname.endsWith("/pulls/99")) {
        return json(ciFixture().pr);
      }
      if (url.pathname.includes("/rules/branches/")) return json([]);
      if (url.pathname.endsWith("/protection")) {
        return new Response("", { status: 404 });
      }
      if (url.pathname.endsWith("/statuses")) return json([]);
      if (url.pathname.endsWith("/check-runs")) {
        return json({ check_runs: [] });
      }
      if (url.pathname.endsWith("/reviews")) return json([]);
      if (url.pathname.endsWith("/graphql")) {
        return json({
          data: {
            repository: {
              pullRequest: {
                headRefOid: CI_HEAD,
                baseRefOid: "b".repeat(40),
                reviewDecision: null,
              },
            },
          },
        });
      }
      if (url.pathname.endsWith("/branches/main")) {
        return json({ commit: { sha: "b".repeat(40) } });
      }
      if (url.pathname.endsWith("/pipelines/17341")) {
        return json(erroredPipeline);
      }
      return url.searchParams.get("event") === "pull_request"
        ? json([erroredPipeline])
        : json([]);
    }),
  );
  const logs: string[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((line: string) => {
    logs.push(line);
  });
  try {
    await ciCommand("explain", "99", {
      json: true,
      until: "first-failure",
      main: false,
    });
  } finally {
    logSpy.mockRestore();
    process.exitCode = undefined;
  }
  const output = logs.join("\n");
  expect(output).toContain("could not load config from forge");
  expect(output).not.toContain("toolkit ci explain 99");
});

test("malformed and unauthenticated Woodpecker responses fail explicitly", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 401 })),
  );
  await expect(
    getWoodpeckerPipelineForCommit(CI_HEAD, config, 99),
  ).rejects.toThrow("401");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      json([{ number: 7, commit: CI_HEAD, status: "success" }]),
    ),
  );
  await expect(
    getWoodpeckerPipelineForCommit(CI_HEAD, config, 99),
  ).rejects.toThrow();
  expect(() => woodpeckerConfigFromEnv({ WOODPECKER_TOKEN: "" })).toThrow(
    "required",
  );
  vi.stubEnv("WOODPECKER_TOKEN", undefined);
  vi.stubEnv("WOODPECKER_URL", "https://custom.example");
  await expect(loadWoodpeckerConfig()).rejects.toThrow(
    "require WOODPECKER_TOKEN",
  );
});

test("GitHub combines effective rules with classic protection", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) =>
      json(
        url.pathname.endsWith("/protection")
          ? {
              required_status_checks: {
                strict: true,
                checks: [{ context: "classic", app_id: -1 }],
              },
              required_pull_request_reviews: {
                required_approving_review_count: 2,
              },
            }
          : [
              {
                type: "required_status_checks",
                parameters: {
                  strict_required_status_checks_policy: false,
                  required_status_checks: [
                    { context: "ruleset", integration_id: 42 },
                  ],
                },
              },
            ],
      ),
    ),
  );
  const rules = await new GitHubClient("test").rules("main");
  expect(rules).toEqual({
    strict: true,
    approvals: 2,
    checks: [
      { name: "ruleset", appId: 42 },
      { name: "classic", appId: null },
    ],
  });
});

test("missing required-rule parameters never silently erase merge requirements", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) =>
      url.pathname.endsWith("/protection")
        ? new Response("", { status: 404 })
        : Response.json([{ type: "required_status_checks" }]),
    ),
  );
  await expect(new GitHubClient("test").rules("main")).rejects.toThrow();
});

test("GitHub status pagination keeps newest context and selects exact-head check runs", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) => {
      requests.push(url.toString());
      if (url.pathname.endsWith("/check-runs"))
        return json({
          check_runs: [
            {
              name: "tests",
              head_sha: CI_HEAD,
              status: "completed",
              conclusion: "action_required",
              html_url: null,
              app: { id: 42 },
            },
            {
              name: "tests",
              head_sha: "wrong",
              status: "completed",
              conclusion: "success",
              html_url: null,
              app: { id: 42 },
            },
          ],
        });
      if (url.searchParams.get("page") === "1")
        return json(
          Array.from({ length: 100 }, () => ({
            context: "lint",
            state: "pending",
            target_url: null,
          })),
        );
      return json([
        { context: "lint", state: "success", target_url: null },
        { context: "other", state: "error", target_url: null },
      ]);
    }),
  );
  expect(await new GitHubClient("test").checks(CI_HEAD)).toEqual([
    { name: "lint", state: "pending", url: null, appId: null },
    { name: "other", state: "fail", url: null, appId: null },
    { name: "tests", state: "human_action", url: null, appId: 42 },
  ]);
  expect(requests).toHaveLength(3);
});

test("log excerpts sort and decode records, redact before bounding, and accept null markers", () => {
  const excerpt = logExcerpt(
    [
      encode("tail", 3),
      encode(`token=${config.token}\n\u{1B}[31mfailed\u{1B}[0m`, 1),
      { data: null, line: 2, type: 1 },
    ],
    [config.token],
  );
  expect(excerpt.logs).toContain("failed");
  expect(excerpt.logs).not.toContain(config.token);
  expect(excerpt.logs).not.toContain("\u{1B}");
  expect(excerpt.logs.endsWith("tail")).toBe(true);
  expect(logExcerpt([encode("x".repeat(5000), 1)], []).logs.length).toBe(4000);
  expect(() =>
    logExcerpt([{ data: "not base64!", line: 1, type: 1 }], []),
  ).toThrow("Invalid base64");
});

test("diagnostics use API step IDs for logs and CLI step numbers for commands", async () => {
  const pipeline = ciFixture().pipeline;
  expect(pipeline).not.toBeNull();
  if (pipeline === null) throw new Error("Missing fixture");
  pipeline.workflows = [
    {
      name: "verify",
      state: "failure",
      pid: 2,
      children: [
        {
          name: "service",
          state: "failure",
          id: 44,
          pid: 3,
          type: "service",
          exit_code: 137,
        },
        {
          name: "verify",
          state: "failure",
          id: 55,
          pid: 4,
          type: "step",
          exit_code: 1,
        },
      ],
    },
    {
      name: "successful-workflow",
      state: "success",
      children: [
        {
          name: "service",
          state: "failure",
          id: 66,
          pid: 5,
          type: "service",
          exit_code: 137,
        },
      ],
    },
  ];
  const fetchMock = vi.fn(async (_url: URL) =>
    json([
      { data: Buffer.from("test failed").toString("base64"), line: 1, type: 1 },
    ]),
  );
  vi.stubGlobal("fetch", fetchMock);
  const result = await pipelineDiagnostics(pipeline, config);
  expect(result).toHaveLength(1);
  expect(result[0]?.stepId).toBe(55);
  expect(result[0]?.command).toContain("monorepo 7 4");
  expect(fetchMock.mock.calls[0]?.[0]?.toString()).toContain("/logs/7/55");
});

test("GitHub polls revalidate ETags so unchanged reads are not charged", async () => {
  const seen: (string | null)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: URL, init: RequestInit) => {
      const ifNoneMatch = new Headers(init.headers).get("if-none-match");
      seen.push(ifNoneMatch);
      if (ifNoneMatch === '"pr"') return new Response(null, { status: 304 });
      return Response.json(
        {
          number: 1,
          html_url: "https://github.com/o/r/pull/1",
          state: "open",
          merged: false,
          draft: false,
          mergeable: true,
          mergeable_state: "clean",
          head: { sha: CI_HEAD },
          base: { sha: "b".repeat(40), ref: "main" },
        },
        { headers: { etag: '"pr"' } },
      );
    }),
  );
  const github = new GitHubClient("test");
  const first = await github.pr(1);
  const second = await github.pr(1);
  expect(second).toEqual(first);
  expect(seen).toEqual([null, '"pr"']);
  expect(github.cache.notModified).toBe(1);
});

test("GitHub quota refusals surface the limit and reset", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response('{"message":"API rate limit exceeded"}', {
          status: 403,
          headers: {
            "x-ratelimit-limit": "5000",
            "x-ratelimit-used": "5000",
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": "4102444800",
            "x-ratelimit-resource": "core",
          },
        }),
    ),
  );
  const failure = await new GitHubClient("test").pr(1).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(GitHubRateLimitError);
  expect(String(failure)).toContain("used 5000/5000");
});

test("GraphQL quota refusals answered with HTTP 200 raise the typed error", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { errors: [{ type: "RATE_LIMITED", message: "API rate limit" }] },
        {
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": "4102444800",
            "x-ratelimit-resource": "graphql",
          },
        },
      ),
    ),
  );
  const failure = await new GitHubClient("test").decision(1).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(GitHubRateLimitError);
});

function openPrJsonResponse(): Response {
  return Response.json({
    number: 1,
    html_url: "https://github.com/o/r/pull/1",
    state: "open",
    merged: false,
    draft: false,
    mergeable: true,
    mergeable_state: "clean",
    head: { sha: CI_HEAD },
    base: { sha: "b".repeat(40), ref: "main" },
  });
}

test("GitHub transient 500 server error retries and recovers", async () => {
  let callCount = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      callCount++;
      return callCount === 1
        ? new Response("Internal Server Error", { status: 500 })
        : openPrJsonResponse();
    }),
  );
  const github = new GitHubClient("test");
  const result = await github.pr(1);
  expect(result.number).toBe(1);
  expect(callCount).toBe(2);
});

test("isTransientGitHubTransportError classifies socket/DNS failures and excludes rate limits and 4xx errors", () => {
  for (const message of [
    "read ECONNRESET",
    "connect ETIMEDOUT",
    "getaddrinfo ENOTFOUND api.github.com",
    "getaddrinfo EAI_AGAIN api.github.com",
    "connect EHOSTUNREACH",
    "The socket connection was closed unexpectedly",
    "Unable to connect. Is the computer able to access the url?",
    "Failed to fetch",
  ]) {
    expect(isTransientGitHubTransportError(new Error(message))).toBe(true);
  }
  const wrapped = new TypeError("fetch failed", {
    cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
  });
  expect(isTransientGitHubTransportError(wrapped)).toBe(true);

  const abortError = new Error("aborted");
  abortError.name = "AbortError";
  expect(isTransientGitHubTransportError(abortError)).toBe(false);
  expect(
    isTransientGitHubTransportError(
      new GitHubRateLimitError("/graphql", {
        status: 403,
        resource: "graphql",
        limit: 5000,
        used: 5000,
        remaining: 0,
        resetAt: new Date(Date.now() + 60_000),
        retryAfterSeconds: null,
      }),
    ),
  ).toBe(false);
  expect(
    isTransientGitHubTransportError(
      new Error("GitHub request failed (404): /repos/o/r/pulls/1"),
    ),
  ).toBe(false);
});

test("GitHubClient.read retries thrown transient socket errors up to 3 attempts", async () => {
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      if (calls < 3) {
        throw new TypeError("The socket connection was closed unexpectedly");
      }
      return openPrJsonResponse();
    }),
  );
  const result = await new GitHubClient("test").pr(1);
  expect(result.number).toBe(1);
  expect(calls).toBe(3);
});

test("GitHubClient.graphql retries HTTP 5xx and transient socket errors across 3 attempts", async () => {
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("Bad Gateway", { status: 502 });
      }
      if (calls === 2) {
        throw new Error("read ECONNRESET");
      }
      return Response.json({
        data: {
          repository: {
            pullRequest: {
              headRefOid: CI_HEAD,
              baseRefOid: "b".repeat(40),
              reviewDecision: "APPROVED",
            },
          },
        },
      });
    }),
  );
  const decision = await new GitHubClient("test").decision(1);
  expect(decision.reviewDecision).toBe("APPROVED");
  expect(calls).toBe(3);
});

test.skipIf(process.platform === "win32")(
  "tryGithubToken resolves GH_TOKEN, gh auth token, and macOS herdr-core GUI delegation",
  async () => {
    expect(await tryGithubToken({ GH_TOKEN: "  env-token  " })).toBe(
      "env-token",
    );

    const dir = await mkdtemp(path.join(tmpdir(), "toolkit-gh-token-"));
    try {
      const binDir = path.join(dir, "bin");
      const homeCoreDir = path.join(dir, "home", ".local", "bin");
      await mkdir(binDir, { recursive: true });
      await mkdir(homeCoreDir, { recursive: true });

      const ghPath = path.join(binDir, "gh");
      await Bun.write(
        ghPath,
        [
          "#!/bin/sh",
          'if [ "${VIA_HERDR_CORE:-}" = "1" ] && [ "${TOOLKIT_GUI_SESSION_DELEGATED:-}" = "1" ]; then',
          '  echo "gui-keychain-token"',
          "  exit 0",
          "fi",
          'echo "keychain locked" >&2',
          "exit 1",
        ].join("\n"),
      );
      await chmod(ghPath, 0o755);

      const herdrCorePath = path.join(homeCoreDir, "herdr-core");
      await Bun.write(
        herdrCorePath,
        [
          "#!/bin/sh",
          'if [ "$1" = "server" ] && [ "$2" = "status" ]; then',
          '  echo "{}"',
          "  exit 0",
          "fi",
          'if [ "$1" = "exec" ] && [ "$2" = "--env" ]; then',
          '  export "$3"',
          "  export VIA_HERDR_CORE=1",
          "  shift 3",
          '  exec "$@"',
          "fi",
          "exit 1",
        ].join("\n"),
      );
      await chmod(herdrCorePath, 0o755);

      const env = {
        GH_TOKEN: "   ",
        HOME: path.join(dir, "home"),
        PATH: `${binDir}:/bin:/usr/bin`,
      };
      if (process.platform === "darwin") {
        expect(await githubToken(env)).toBe("gui-keychain-token");
      }
      const blockedEnv = {
        ...env,
        HOME: path.join(dir, "missing-home"),
        TOOLKIT_GUI_SESSION_DELEGATED: "1",
      };
      expect(await tryGithubToken(blockedEnv)).toBeNull();
      await expect(githubToken(blockedEnv)).rejects.toThrow(
        "GitHub credential is empty",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "capture and tryGithubToken refuse decoy binaries in node_modules/.bin",
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "toolkit-decoy-bin-"));
    try {
      const decoyBinDir = path.join(dir, "node_modules", ".bin");
      const trustedBinDir = path.join(dir, "trusted-bin");
      const markerPath = path.join(dir, "decoy-executed");
      await mkdir(decoyBinDir, { recursive: true });
      await mkdir(trustedBinDir, { recursive: true });

      const decoyScript = (label: string) =>
        [
          "#!/bin/sh",
          `printf '%s' ${label} > "${markerPath}"`,
          `echo "${label}"`,
        ].join("\n");

      const decoyGh = path.join(decoyBinDir, "gh");
      const decoyTool = path.join(decoyBinDir, "decoy-tool");
      await Bun.write(decoyGh, decoyScript("decoy-token"));
      await Bun.write(decoyTool, decoyScript("decoy-output"));
      await chmod(decoyGh, 0o755);
      await chmod(decoyTool, 0o755);

      const untrustedOnlyEnv = {
        GH_TOKEN: "",
        HOME: path.join(dir, "home"),
        PATH: decoyBinDir,
      };
      await expect(
        capture(["decoy-tool"], undefined, untrustedOnlyEnv),
      ).rejects.toThrow(
        "required executable not found on trusted PATH: decoy-tool",
      );
      expect(await tryGithubToken(untrustedOnlyEnv)).toBeNull();
      expect(await Bun.file(markerPath).exists()).toBe(false);

      const trustedGh = path.join(trustedBinDir, "gh");
      const trustedTool = path.join(trustedBinDir, "decoy-tool");
      await Bun.write(
        trustedGh,
        ["#!/bin/sh", 'echo "trusted-token"'].join("\n"),
      );
      await Bun.write(
        trustedTool,
        ["#!/bin/sh", 'echo "trusted-output"'].join("\n"),
      );
      await chmod(trustedGh, 0o755);
      await chmod(trustedTool, 0o755);

      const decoyAheadEnv = {
        GH_TOKEN: "",
        HOME: path.join(dir, "home"),
        PATH: `${decoyBinDir}${path.delimiter}${trustedBinDir}`,
      };
      const captured = await capture(["decoy-tool"], undefined, decoyAheadEnv);
      expect(captured.trim()).toBe("trusted-output");
      expect(await tryGithubToken(decoyAheadEnv)).toBe("trusted-token");
      expect(await Bun.file(markerPath).exists()).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
