import { afterEach, expect, test, vi } from "vitest";
import {
  ciFreezeCommand,
  formatFreezePlan,
  readFreezePlan,
} from "#commands/ci-freeze.ts";
import { GitHubClient, REPOSITORY } from "#lib/ci/github.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import {
  CI_HEAD,
  MAIN_WOODPECKER_CONFIG as config,
  mainPipeline,
} from "#test/lib/ci/fixtures.ts";

const older = "b".repeat(40);
const full = {
  ...mainPipeline(21, "push"),
  workflows: [
    "verify",
    "playwright-e2e",
    "playwright-media-e2e",
    "images",
    "helm-push",
    "sites",
    "delivery-publish",
  ].map((name) => ({ name, state: "success" })),
};

function mockApi({
  list = [full],
  detail = full,
  secondHead = CI_HEAD,
  queue = [],
  repo = REPOSITORY,
}: {
  list?: WoodpeckerPipeline[];
  detail?: WoodpeckerPipeline;
  secondHead?: string;
  queue?: unknown[];
  repo?: string;
} = {}) {
  let mainReads = 0;
  const fetch = vi.fn(async (input: URL, init?: RequestInit) => {
    expect(init?.method ?? "GET").toBe("GET");
    const url = new URL(input);
    switch (url.pathname) {
      case `/repos/${REPOSITORY}/branches/main`:
        mainReads++;
        return Response.json({
          commit: { sha: mainReads === 1 ? CI_HEAD : secondHead },
        });
      case `/api/repos/${String(config.repoId)}`:
        return Response.json({ full_name: repo, default_branch: "main" });
      case `/api/repos/${String(config.repoId)}/pipelines`:
        expect(url.searchParams.get("event")).toBe("push");
        expect(url.searchParams.get("branch")).toBe("main");
        return Response.json(list);
      case `/api/repos/${String(config.repoId)}/pipelines/${String(detail.number)}`:
        return Response.json(detail);
      case "/api/pipelines":
        return Response.json(queue);
      default:
        throw new Error("Unexpected API read");
    }
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const read = (head?: string) =>
  readFreezePlan(new GitHubClient("test-token"), config, head);

afterEach(() => vi.unstubAllGlobals());

test("binds the exact main push and prints the scoped queue and coordination prompt", async () => {
  mockApi({
    list: [{ ...full, number: 22, event: "manual" }, full],
    queue: [
      {
        repo_id: config.repoId,
        number: 22,
        event: "manual",
        commit: CI_HEAD,
        status: "running",
        started: 21,
      },
      {
        repo_id: config.repoId,
        number: 20,
        event: "push",
        commit: older,
        status: "pending",
        message: "untrusted queue metadata",
      },
      {
        repo_id: config.repoId,
        number: 21,
        event: "push",
        commit: CI_HEAD,
        status: "running",
      },
      { repo_id: 2, number: 999 },
    ],
  });
  const plan = await read(CI_HEAD);
  expect(plan.headSha).toBe(CI_HEAD);
  expect(plan.exactPush).toMatchObject({ number: 21, fullGreen: true });
  expect(plan.competing.map(({ number, state }) => [number, state])).toEqual([
    [20, "pending"],
    [22, "running"],
  ]);
  const output = formatFreezePlan(plan);
  expect(output).toContain("Terminal full green yes");
  expect(output).toContain(`toolkit ci wait --main --head ${CI_HEAD}`);
  expect(output).toContain("hc ls --json");
  expect(output).toContain("hc send <terminal> <message>");
  expect(output).toContain("Keep Woodpecker admission open");
  expect(output).toContain(
    "only explicitly authorized repository/pipeline IDs",
  );
  expect(output).toContain("D8 preclaim or successor");
  expect(output).toContain("authorization covers the lock");
  expect(output).toContain(
    "Already-started preclaims can still attempt claims",
  );
  expect(output).toContain("Restore only the temporary controls");
  expect(output).not.toContain("untrusted queue metadata");
  expect(output).not.toContain("#999");
});

test("withholds the verdict when a workflow or final state is missing, failed or incomplete", async () => {
  const cases = [
    { finished: 0 },
    { errors: [{ message: "Native pipeline error" }] },
    { workflows: full.workflows.filter(({ name }) => name !== "sites") },
    {
      workflows: full.workflows.map((lane) =>
        lane.name === "playwright-media-e2e"
          ? { ...lane, state: "skipped" }
          : lane,
      ),
    },
    {
      workflows: [
        ...full.workflows,
        { name: "tofu-archives", state: "failure" },
      ],
    },
  ];
  for (const overrides of cases) {
    mockApi({ detail: { ...full, ...overrides } });
    const plan = await read();
    expect(plan.exactPush?.fullGreen).toBe(false);
  }
});

test("accepts the legacy unified browser graph and allows optional skipped workflows", async () => {
  mockApi({
    detail: {
      ...full,
      workflows: [
        ...full.workflows.filter(({ name }) => name !== "playwright-media-e2e"),
        { name: "ci-base-refresh", state: "skipped" },
      ],
    },
  });
  const plan = await read();
  expect(plan.exactPush?.fullGreen).toBe(true);
});

test("reports missing exact native history and still protects a just-arrived exact push in the queue", async () => {
  mockApi({
    list: [
      { ...full, number: 22, event: "manual" },
      { ...full, commit: older },
    ],
    queue: [
      {
        repo_id: config.repoId,
        number: 21,
        event: "push",
        commit: CI_HEAD,
        status: "pending",
      },
    ],
  });
  const plan = await read();
  expect(plan.exactPush).toBeNull();
  expect(plan.competing).toEqual([]);
  expect(formatFreezePlan(plan)).toContain("Exact main push absent");
});

test("refuses a stale pin before contacting Woodpecker and refuses main movement during the read", async () => {
  const fetch = mockApi();
  await expect(read(older)).rejects.toThrow("Expected main");
  expect(fetch).toHaveBeenCalledTimes(1);
  mockApi({ secondHead: older });
  await expect(read()).rejects.toThrow("GitHub main changed");
});

test("refuses a mismatched native repository or substituted run", async () => {
  mockApi({ repo: "another/repo" });
  await expect(read()).rejects.toThrow("canonical GitHub main");
  mockApi({ detail: { ...full, event: "manual" } });
  await expect(read()).rejects.toThrow("does not match its listed main run");
});

test("a provider error preserves JSON and removes both resolved credentials", async () => {
  const github = "test-github-credential-exact";
  const woodpecker = "test-woodpecker-credential-exact";
  const exitCode = process.exitCode;
  const log = vi.spyOn(console, "log").mockImplementation(vi.fn());
  vi.stubEnv("GH_TOKEN", github);
  vi.stubEnv("WOODPECKER_TOKEN", woodpecker);
  vi.stubEnv("WOODPECKER_URL", config.baseUrl);
  vi.stubEnv("WOODPECKER_REPO_ID", String(config.repoId));
  vi.spyOn(GitHubClient, "shared").mockImplementation(
    (token) => new GitHubClient(token),
  );
  vi.stubGlobal("fetch", async () => {
    throw new Error(`Provider error ${github} ${woodpecker}`);
  });
  try {
    await ciFreezeCommand(["plan", "--json"]);
    expect(process.exitCode).toBe(2);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      '{"outcome":"error","ready":false,"error":"Provider error [REDACTED] [REDACTED]"}',
    );
  } finally {
    process.exitCode = exitCode;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});

test("skips authenticate on help and invalid flags, and resolves credentials before reading live state", async () => {
  const exitCode = process.exitCode;
  const log = vi.spyOn(console, "log").mockImplementation(vi.fn());
  const error = vi.spyOn(console, "error").mockImplementation(vi.fn());
  const authenticate = vi.fn(async () => {
    throw new Error("broker called");
  });
  try {
    await ciFreezeCommand(["plan", "--help"], authenticate);
    expect(authenticate).not.toHaveBeenCalled();

    await ciFreezeCommand(["plan", "--head", "short"], authenticate);
    expect(authenticate).not.toHaveBeenCalled();

    await ciFreezeCommand(["plan", "--json"], authenticate);
    expect(authenticate).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(2);
    expect(log).toHaveBeenLastCalledWith(
      '{"outcome":"error","ready":false,"error":"broker called"}',
    );
  } finally {
    process.exitCode = exitCode;
    log.mockRestore();
    error.mockRestore();
  }
});
