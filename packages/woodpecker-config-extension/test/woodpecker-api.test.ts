import { describe, expect, test, vi } from "vitest";
import { parse } from "yaml";
import { UpstreamLookupError } from "#src/errors.ts";
import {
  lastCommitWithSuccessfulWorkflows,
  lastPipelineWithSuccessfulWorkflows,
  lastSuccessfulCommit,
  shareBrowserProof,
} from "#src/woodpecker-api.ts";
import { buildPipelineSteps } from "#src/pipeline/steps.ts";
import { BROWSER_WORKFLOWS } from "#src/pipeline/lanes/playwright.ts";
import { pipelineComparison } from "#src/pipeline/merge/proposal.ts";
import { PipelineSchema } from "#src/schemas.ts";
import fixture from "./fixtures/woodpecker-v3.18.1-config-request.json" with { type: "json" };
import { emitWorkflow } from "#src/pipeline/emit.ts";
import { TEST_IDENTITY, TEST_IMAGES as IMAGES } from "./identity.ts";

function jsonResponse(body: unknown): Response {
  return Response.json(body);
}

describe("last successful commit", () => {
  test("queries the default branch for successful push pipelines", async () => {
    let seen: URL | undefined;
    const commit = await lastSuccessfulCommit(7, "main", {
      baseUrl: "https://woodpecker.example.com",
      token: "t",
      fetchImpl: async (input) => {
        seen = new URL(input instanceof Request ? input.url : input);
        return jsonResponse([{ commit: "abc", status: "success" }]);
      },
    });
    expect(commit).toBe("abc");
    expect(seen?.pathname).toBe("/api/repos/7/pipelines");
    expect(seen?.searchParams.get("branch")).toBe("main");
    expect(seen?.searchParams.get("status")).toBe("success");
  });

  /**
   * A branch that has never gone green must compare against nothing, which
   * selects every lane. A plausible-but-wrong base would silently narrow CI.
   */
  test("returns undefined when nothing has ever succeeded", async () => {
    const commit = await lastSuccessfulCommit(7, "main", {
      baseUrl: "https://woodpecker.example.com",
      token: "t",
      fetchImpl: async () => jsonResponse([]),
    });
    expect(commit).toBeUndefined();
  });

  /** Do not trust the server to have honoured the status filter. */
  test("ignores a non-successful pipeline even if the server returns one", async () => {
    const commit = await lastSuccessfulCommit(7, "main", {
      baseUrl: "https://woodpecker.example.com",
      token: "t",
      fetchImpl: async () =>
        jsonResponse([{ commit: "bad", status: "failure" }]),
    });
    expect(commit).toBeUndefined();
  });

  test("fails loudly on an API error with UpstreamLookupError for transient failures", async () => {
    const serverError = await lastSuccessfulCommit(7, "main", {
      baseUrl: "https://woodpecker.example.com",
      token: "t",
      fetchImpl: async () => new Response("", { status: 500 }),
    }).catch((error: unknown) => error);
    expect(serverError).toBeInstanceOf(UpstreamLookupError);
    expect(serverError).toMatchObject({
      service: "woodpecker",
      status: 500,
      message: "could not list Woodpecker pipelines (500)",
    });

    await expect(
      lastSuccessfulCommit(7, "main", {
        baseUrl: "https://woodpecker.example.com",
        token: "t",
        fetchImpl: () => Promise.reject(new TypeError("Unable to connect")),
      }),
    ).rejects.toThrow(UpstreamLookupError);

    const authError = await lastSuccessfulCommit(7, "main", {
      baseUrl: "https://woodpecker.example.com",
      token: "t",
      fetchImpl: async () => new Response("", { status: 401 }),
    }).catch((error: unknown) => error);
    expect(authError).toBeInstanceOf(Error);
    expect(authError).not.toBeInstanceOf(UpstreamLookupError);
  });
});

describe("changed base injection", () => {
  test("only the default branch push may advance browser selection, independently of the graph diff", async () => {
    const browserBase = vi.fn(async () => "b".repeat(40));
    const compareChangedFiles = vi.fn(async () => ["bun.lock"]);
    const base = "a".repeat(40);
    const lookups = {
      browserBase,
      compareChangedFiles,
      changedBase: async () => base,
      verifyBase: async () => base,
      imageReleaseBase: async () => ({ commit: base, pipelineNumber: 1 }),
      publicKey: async () => {
        throw new Error("unexpected signing lookup");
      },
      imageFetcher: async () => {
        throw new Error("unexpected image lookup");
      },
    };
    const pr = PipelineSchema.parse(fixture.pipeline);
    await pipelineComparison(pr, fixture.repo, lookups, {});
    expect(browserBase).not.toHaveBeenCalled();
    const main = { ...pr, event: "push", ref: "refs/heads/main" };
    const result = await pipelineComparison(main, fixture.repo, lookups, {});
    expect(browserBase).toHaveBeenCalledWith(
      fixture.repo.id,
      "main",
      main.number,
      { commit: main.commit, created: main.created },
    );
    expect(compareChangedFiles).toHaveBeenCalledWith(
      "shepherdjerred/monorepo",
      base,
      main.commit,
    );
    expect(result.bases).toMatchObject({
      changedBase: base,
      browserBase: "b".repeat(40),
    });
  });

  test("the browser proof reaches exactly three partitions and leaves release selection alone", () => {
    const steps = buildPipelineSteps({
      images: IMAGES,
      changedBase: "release",
      browserBase: "browser",
      verifyBase: "verified",
    });
    const browserSteps = steps.filter(
      (step) => step.environment?.["CI_BROWSER_BASE"] !== undefined,
    );
    expect(browserSteps.map((step) => step.key)).toEqual(BROWSER_WORKFLOWS);
    for (const step of browserSteps) {
      expect(step.environment).toMatchObject({
        CI_BROWSER_BASE: "browser",
        CI_CHANGED_BASE: "release",
      });
    }
    expect(
      steps.find((step) => step.key === "sites")?.environment,
    ).toMatchObject({ CI_CHANGED_BASE: "release" });
  });
  test("writes the resolved base into the step environment", () => {
    const [step] = buildPipelineSteps({
      images: IMAGES,
      changedBase: "deadbeef",
    });
    expect(step?.environment).toMatchObject({ CI_CHANGED_BASE: "deadbeef" });
  });

  test("passes an empty base through rather than omitting it", () => {
    const [step] = buildPipelineSteps({
      images: IMAGES,
      changedBase: undefined,
    });
    expect(step?.environment).toMatchObject({ CI_CHANGED_BASE: "" });
    const parsed: unknown = parse(emitWorkflow(step!, TEST_IDENTITY));
    expect(parsed).toMatchObject({
      steps: [{ environment: { CI_CHANGED_BASE: "" } }],
    });
  });
});

function server(
  pipelines: { number: number; commit: string; status?: string }[],
  workflows: Record<number, { name: string; state: string }[]>,
  observedUrls?: URL[],
) {
  return async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    observedUrls?.push(url);
    const match = /\/pipelines\/(?<number>\d+)$/u.exec(url.pathname);
    const number = match?.groups?.["number"];
    if (number === undefined) {
      return jsonResponse(
        pipelines.map((entry) => ({ status: "success", ...entry })),
      );
    }
    const parsed = Number(number);
    return jsonResponse({
      commit: pipelines.find((p) => p.number === parsed)?.commit ?? "unknown",
      status: pipelines.find((p) => p.number === parsed)?.status ?? "success",
      workflows: workflows[parsed] ?? [],
    });
  };
}

const options = {
  baseUrl: "https://woodpecker.example.com",
  token: "t",
};

function successfulWorkflow(name: string) {
  return {
    name,
    state: "success",
    children: [{ name, type: "commands", state: "success" }],
  };
}

describe("browser verification on a prior push", () => {
  const push = {
    number: 18,
    branch: "main",
    event: "push",
    ref: "refs/heads/main",
    commit: "a".repeat(40),
    status: "running",
  };
  const workflows = BROWSER_WORKFLOWS.map((name) => successfulWorkflow(name));
  function proof(
    detail: Record<string, unknown>,
    before = 19,
    listed: Record<string, unknown> = {},
  ) {
    return lastCommitWithSuccessfulWorkflows(7, "main", BROWSER_WORKFLOWS, {
      ...options,
      verifiedPushBefore: before,
      fetchImpl: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname === "/api/repos/7/pipelines/18")
          return jsonResponse({ ...push, workflows, ...detail });
        expect(url.pathname).toBe("/api/repos/7/pipelines");
        expect(url.searchParams.get("event")).toBe("push");
        return jsonResponse([{ ...push, ...listed }]);
      },
    });
  }
  test("can use a browser-green push while publication is still running", async () => {
    await expect(proof({})).resolves.toBe(push.commit);
    const green = { status: "success" };
    await expect(proof(green, 19, green)).resolves.toBe(push.commit);
    await expect(proof({}, 18)).resolves.toBeUndefined();
  });

  const failed = { status: "failure" };
  const passed = [...workflows, successfulWorkflow("verify")];
  function failedProof(
    detail: Record<string, unknown> = {},
    listed: Record<string, unknown> = {},
  ) {
    return proof({ ...failed, workflows: passed, ...detail }, 19, {
      ...failed,
      ...listed,
    });
  }
  test("retains verified browser results after an unrelated image failure", async () => {
    const images = { name: "images", state: "failure", children: [] };
    await expect(failedProof({ workflows: [...passed, images] })).resolves.toBe(
      push.commit,
    );
  });
  test.each([
    { status: "running" },
    { status: "success" },
    { status: "canceled" },
    { status: "killed" },
    { from_fork: true },
    { event: "manual" },
    { branch: "other" },
    { ref: "refs/heads/other" },
    { commit: "invalid" },
    { commit: "b".repeat(40) },
  ])("rejects inconsistent failed push identity %#", async (invalid) => {
    await expect(failedProof(invalid)).resolves.toBeUndefined();
    await expect(failedProof({}, invalid)).resolves.toBeUndefined();
  });
  test.each(["verify", ...BROWSER_WORKFLOWS])(
    "requires one successful %s workflow and command on a failed push",
    async (name) => {
      const others = passed.filter((item) => item.name !== name);
      const workflow = successfulWorkflow(name);
      const command = { name, type: "commands", state: "success" };
      for (const invalid of [
        [],
        [workflow, workflow],
        [{ ...workflow, state: "failure" }],
        [{ ...workflow, state: "skipped" }],
        [{ ...workflow, children: [] }],
        [{ ...workflow, children: [command, command] }],
        [{ ...workflow, children: [{ ...command, name: "other" }] }],
        [{ ...workflow, children: [{ ...command, type: "clone" }] }],
        [{ ...workflow, children: [{ ...command, state: "failure" }] }],
        [{ ...workflow, children: [{ ...command, state: "skipped" }] }],
      ]) {
        await expect(
          failedProof({ workflows: [...others, ...invalid] }),
        ).resolves.toBeUndefined();
      }
    },
  );
  test("repeated configuration keeps the first proof after image-waiter cleanup", async () => {
    const consumer = { commit: "b".repeat(40), created: 123 };
    let clock = 0;
    let status = "running";
    const read = vi.fn(() => proof({ status }));
    const base = shareBrowserProof(read, () => clock);
    const configure = () => base(7, "main", 19, consumer);
    expect(await configure()).toBe(push.commit);
    status = "killed";
    clock = 1613;
    expect(await configure()).toBe(push.commit);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await base(8, "main", 19, consumer)).toBeUndefined();
    expect(await base(7, "other", 19, consumer)).toBeUndefined();
    expect(await base(7, "main", 20, consumer)).toBeUndefined();
    expect(
      await base(7, "main", 19, { ...consumer, created: 124 }),
    ).toBeUndefined();
    expect(
      await base(7, "main", 19, { ...consumer, commit: "c".repeat(40) }),
    ).toBeUndefined();
    clock = 20_000;
    expect(await configure()).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(7);
  });

  test("shares in-flight work but retains neither missing nor failed lookups", async () => {
    const read = vi
      .fn(() => proof({}))
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce(undefined);
    const base = shareBrowserProof(read);
    const configure = () =>
      base(7, "main", 19, { commit: "b".repeat(40), created: 123 });
    await expect(configure()).rejects.toThrow("unavailable");
    expect(await configure()).toBeUndefined();
    expect(await Promise.all([configure(), configure()])).toEqual([
      push.commit,
      push.commit,
    ]);
    expect(read).toHaveBeenCalledTimes(3);
  });

  test("bounds retained pushes and requires a complete consumer identity", async () => {
    const read = vi.fn(async () => push.commit);
    const base = shareBrowserProof(read);
    const consumer = { commit: "b".repeat(40), created: 123 };
    for (let number = 19; number < 36; number++)
      await base(7, "main", number, consumer);
    await base(7, "main", 19, consumer);
    expect(read).toHaveBeenCalledTimes(18);
    for (const incomplete of [
      { ...consumer, commit: "" },
      { ...consumer, created: 0 },
    ]) {
      await base(7, "main", 19, incomplete);
      await base(7, "main", 19, incomplete);
    }
    expect(read).toHaveBeenCalledTimes(22);
  });
  test.each([
    { event: "manual" },
    { branch: "feature" },
    { ref: "refs/heads/feature" },
    { number: 17 },
    { commit: "b".repeat(40) },
    { from_fork: true },
    { status: "killed" },
    { workflows: workflows.slice(1) },
    { workflows: [...workflows, workflows[0]] },
    {
      workflows: workflows.map((workflow) => ({
        ...workflow,
        state: "failure",
      })),
    },
    {
      workflows: workflows.map((workflow) => ({ ...workflow, children: [] })),
    },
    {
      workflows: workflows.map((workflow) => ({
        ...workflow,
        children: [{ name: workflow.name, type: "commands", state: "skipped" }],
      })),
    },
  ])("rejects incomplete or mismatched push evidence %#", async (detail) => {
    await expect(proof(detail)).resolves.toBeUndefined();
  });
});

describe("last commit with successful workflows", () => {
  test("artifact reuse requires the complete producing pipeline to succeed", async () => {
    const fetchImpl = server(
      [
        { number: 101, commit: "failed-review", status: "failure" },
        { number: 100, commit: "qualified" },
      ],
      {
        101: [
          { name: "images", state: "success" },
          { name: "helm-push", state: "success" },
        ],
        100: [
          { name: "images", state: "success" },
          { name: "helm-push", state: "success" },
        ],
      },
    );
    await expect(
      lastPipelineWithSuccessfulWorkflows(7, "main", ["images", "helm-push"], {
        ...options,
        fetchImpl,
        requirePipelineSuccess: true,
      }),
    ).resolves.toEqual({ commit: "qualified", pipelineNumber: 100 });
    await expect(
      lastPipelineWithSuccessfulWorkflows(7, "main", ["images", "helm-push"], {
        ...options,
        fetchImpl,
      }),
    ).resolves.toEqual({ commit: "failed-review", pipelineNumber: 101 });
  });

  test("keeps the qualifying commit paired with its pipeline's handoffs", async () => {
    await expect(
      lastPipelineWithSuccessfulWorkflows(
        7,
        "main",
        ["images", "version-commit-back"],
        {
          ...options,
          fetchImpl: server(
            [
              { number: 6524, commit: "newer-failed-release" },
              { number: 6485, commit: "published-release" },
            ],
            {
              6524: [
                { name: "images", state: "success" },
                { name: "version-commit-back", state: "killed" },
              ],
              6485: [
                { name: "images", state: "success" },
                { name: "version-commit-back", state: "success" },
              ],
            },
          ),
        },
      ),
    ).resolves.toEqual({ commit: "published-release", pipelineNumber: 6485 });
  });

  test("returns the newest commit where every named workflow succeeded", async () => {
    const commit = await lastCommitWithSuccessfulWorkflows(
      7,
      "main",
      ["images", "version-commit-back"],
      {
        ...options,
        fetchImpl: server(
          [
            { number: 3, commit: "newest" },
            { number: 2, commit: "older" },
          ],
          {
            3: [{ name: "images", state: "success" }],
            2: [
              { name: "images", state: "success" },
              { name: "version-commit-back", state: "success" },
            ],
          },
        ),
      },
    );
    // Pipeline 3 is newer but never pinned, so it cannot be the base.
    expect(commit).toBe("older");
  });

  /**
   * A pipeline can go green overall with these workflows skipped. Treating
   * such a commit as the base would make the next build believe images exist
   * for content that was never built.
   */
  test("ignores a green pipeline whose workflows were skipped", async () => {
    const commit = await lastCommitWithSuccessfulWorkflows(
      7,
      "main",
      ["images"],
      {
        ...options,
        fetchImpl: server([{ number: 5, commit: "green" }], {
          5: [{ name: "images", state: "skipped" }],
        }),
      },
    );
    expect(commit).toBeUndefined();
  });

  test("returns undefined when nothing qualifies", async () => {
    const commit = await lastCommitWithSuccessfulWorkflows(
      7,
      "main",
      ["images"],
      { ...options, fetchImpl: server([], {}) },
    );
    expect(commit).toBeUndefined();
  });

  test("filters status=success with perPage=5 when requirePipelineSuccess is true", async () => {
    const observed: URL[] = [];
    const result = await lastPipelineWithSuccessfulWorkflows(
      7,
      "main",
      ["images", "helm-push"],
      {
        ...options,
        requirePipelineSuccess: true,
        fetchImpl: server(
          [
            { number: 202, commit: "canceled-run", status: "canceled" },
            { number: 201, commit: "green-release", status: "success" },
          ],
          {
            201: [
              { name: "images", state: "success" },
              { name: "helm-push", state: "success" },
            ],
          },
          observed,
        ),
      },
    );
    expect(result).toEqual({ commit: "green-release", pipelineNumber: 201 });
    expect(observed[0]?.searchParams.get("status")).toBe("success");
    expect(observed[0]?.searchParams.get("perPage")).toBe("5");
    expect(observed.map((url) => url.pathname)).toEqual([
      "/api/repos/7/pipelines",
      "/api/repos/7/pipelines/201",
    ]);
  });

  test("scans past >20 consecutive canceled/killed runs without N+1 detail fetches", async () => {
    const observed: URL[] = [];
    const canceled = Array.from({ length: 30 }, (_, index) => ({
      number: 500 - index,
      commit: `canceled-${String(index)}`,
      status: index % 2 === 0 ? "canceled" : "killed",
    }));
    const commit = await lastCommitWithSuccessfulWorkflows(
      7,
      "main",
      ["verify"],
      {
        ...options,
        fetchImpl: server(
          [
            ...canceled,
            { number: 470, commit: "skipped-run", status: "skipped" },
            { number: 469, commit: "declined-run", status: "declined" },
            { number: 468, commit: "verified-base", status: "failure" },
          ],
          {
            468: [{ name: "verify", state: "success" }],
          },
          observed,
        ),
      },
    );
    expect(commit).toBe("verified-base");
    expect(observed[0]?.searchParams.get("perPage")).toBe("50");
    expect(observed[0]?.searchParams.get("status")).toBeNull();
    expect(observed.map((url) => url.pathname)).toEqual([
      "/api/repos/7/pipelines",
      "/api/repos/7/pipelines/468",
    ]);
  });

  test("translates Woodpecker 503 and network errors to UpstreamLookupError", async () => {
    await expect(
      lastPipelineWithSuccessfulWorkflows(7, "main", ["verify"], {
        ...options,
        fetchImpl: async () => new Response("", { status: 503 }),
      }),
    ).rejects.toThrow(UpstreamLookupError);

    await expect(
      lastPipelineWithSuccessfulWorkflows(7, "main", ["verify"], {
        ...options,
        fetchImpl: () => Promise.reject(new TypeError("connection reset")),
      }),
    ).rejects.toThrow(UpstreamLookupError);
  });
});
