import { describe, expect, test, vi } from "vitest";
import {
  StackSelectionRejectedError,
  StackSelectionSupersededError,
  UpstreamLookupError,
} from "#src/errors.ts";
import { stackSelection } from "#src/github-stack.ts";
import { PipelineSchema } from "#src/schemas.ts";
import { stackBaseCommands } from "#src/pipeline/merge/stack.ts";
import fixture from "#test-fixtures/woodpecker-v3.18.1-config-request.json" with { type: "json" };

const base = "a".repeat(40);
const parent = "b".repeat(40);
const top = "c".repeat(40);
const branch = (ref: string, sha: string) => ({ ref, sha, repo: { id: 1 } });
const pipeline = PipelineSchema.parse({
  ...fixture.pipeline,
  ref: "refs/pull/12/head",
  commit: top,
  refspec: "top:parent",
  branch: "parent",
  changed_files: ["top-only"],
});

function github(
  options: {
    author?: string;
    approved?: boolean;
    extra?: boolean;
    unregistered?: boolean;
    stale?: boolean;
    truncated?: boolean;
  } = {},
) {
  const root = branch("main", "d".repeat(40));
  const middle = branch("parent", parent);
  const tip = branch("top", top);
  const member = (
    number: number,
    baseRef: typeof root,
    head: typeof root,
    login = "shepherdjerred",
  ) => ({
    number,
    head,
    base: baseRef,
    user: { login },
    state: "open",
    merged_at: null,
  });
  const current = member(12, middle, tip);
  const members = [
    member(11, root, middle, options.author),
    current,
    ...(options.extra === true
      ? [member(13, tip, branch("next", "e".repeat(40)))]
      : []),
  ];
  const stack = { number: 3, base: root, position: 2, size: members.length };
  return async (input: string | URL | Request) => {
    const path = new URL(
      input instanceof Request ? input.url : input,
    ).pathname.slice("/repos/shepherdjerred/monorepo".length);
    switch (path) {
      case "/pulls/12":
        return Response.json({
          ...current,
          stack: options.unregistered === true ? null : stack,
        });
      case "/stacks/3":
        return Response.json({
          number: 3,
          open: true,
          base: root,
          pull_requests: members,
        });
      case "/git/ref/heads/main":
        return Response.json({ object: { sha: base } });
      case "/pulls/11/reviews":
        return Response.json([
          {
            id: 1,
            state: "APPROVED",
            submitted_at: "2026-01-01",
            user: { login: "shepherdjerred" },
            commit_id: options.approved === true ? parent : top,
          },
        ]);
      case "/compare/" + base + "..." + top:
        return Response.json({
          status: "ahead",
          merge_base_commit: { sha: options.stale === true ? root.sha : base },
          files:
            options.truncated === true
              ? Array.from({ length: 300 }, () => ({ filename: "one" }))
              : [{ filename: "new", previous_filename: "old" }],
        });
      default:
        throw new Error("Unexpected GitHub operation " + path);
    }
  };
}

describe("native stack selection", () => {
  test("includes the top delta and both sides of cumulative renames, using the live main tip", async () => {
    for (const ref of ["refs/pull/12/head", "refs/pull/12/merge"]) {
      const selected = await stackSelection(
        { ...pipeline, ref },
        "fixture",
        github(),
      );
      expect(selected).toMatchObject({
        credentialless: false,
        verification: {
          base,
          members: [
            { pr: 11, headSha: parent },
            { pr: 12, headSha: top },
          ],
        },
        paths: ["new", "old", "top-only"],
      });
    }
  });
  test("rejects stale heads, forged chain commands and untrusted ancestors", async () => {
    await expect(
      stackSelection({ ...pipeline, commit: parent }, "fixture", github()),
    ).rejects.toThrow(StackSelectionSupersededError);
    await expect(
      stackSelection({ ...pipeline, commit: parent }, "fixture", github()),
    ).rejects.toThrow("do not match");
    await expect(
      stackSelection(pipeline, "fixture", github({ author: "outsider" })),
    ).rejects.toThrow(StackSelectionRejectedError);
    await expect(
      stackSelection(pipeline, "fixture", github({ author: "outsider" })),
    ).rejects.toThrow("Untrusted");
    expect(() =>
      stackBaseCommands({
        base,
        members: [
          { pr: 11, headSha: parent },
          { pr: 12, headSha: "bad" },
        ],
      }),
    ).toThrow("Invalid");
  });
  test("ordinary and intermediate branches get no stack receipt", async () => {
    expect(
      await stackSelection(
        pipeline,
        "fixture",
        github({ unregistered: true }),
        { retryDelaysMs: [] },
      ),
    ).toBeUndefined();
    const mid = await stackSelection(
      pipeline,
      "fixture",
      github({ extra: true }),
    );
    expect(mid?.verification).toBeUndefined();
  });
  test("retries briefly when git-spice registers pull.stack after pushing (AI-2013)", async () => {
    let calls = 0;
    const delayed = github();
    const unregistered = github({ unregistered: true });
    const selected = await stackSelection(
      pipeline,
      "fixture",
      (input) => {
        const path = new URL(input instanceof Request ? input.url : input)
          .pathname;
        if (path.endsWith("/pulls/12")) {
          calls++;
          return calls === 1 ? unregistered(input) : delayed(input);
        }
        return delayed(input);
      },
      { retryDelaysMs: [10], sleep: () => Promise.resolve() },
    );
    expect(calls).toBe(2);
    expect(selected?.verification?.base).toBe(base);
  });
  test("treats a PR unstacked onto main mid-webhook as a standalone PR instead of HTTP 500", async () => {
    const mainPipeline = PipelineSchema.parse({
      ...fixture.pipeline,
      ref: "refs/pull/12/head",
      commit: top,
      refspec: "top:main",
      branch: "main",
      changed_files: ["top-only"],
    });
    let pullCalls = 0;
    const baseHandler = github();
    const selected = await stackSelection(mainPipeline, "fixture", (input) => {
      const path = new URL(input instanceof Request ? input.url : input)
        .pathname;
      if (path.endsWith("/pulls/12")) {
        pullCalls++;
        if (pullCalls >= 2) {
          return Promise.resolve(
            Response.json({
              number: 12,
              head: branch("top", top),
              base: branch("main", base),
              stack: null,
            }),
          );
        }
      }
      if (path.endsWith("/stacks/3")) {
        return Promise.resolve(
          Response.json({
            number: 3,
            open: true,
            base: branch("main", base),
            pull_requests: [
              {
                number: 11,
                head: branch("parent", parent),
                base: branch("main", base),
                user: { login: "shepherdjerred" },
                state: "open",
                merged_at: null,
              },
            ],
          }),
        );
      }
      return baseHandler(input);
    });
    expect(selected).toBeUndefined();
  });
  test("automation ancestors retain exact-head approval and isolated cache grants", async () => {
    const author = "renovate[bot]";
    expect(
      await stackSelection(pipeline, "fixture", github({ author })),
    ).toEqual({ credentialless: true });
    expect(
      await stackSelection(
        pipeline,
        "fixture",
        github({ author, approved: true }),
      ),
    ).toMatchObject({ credentialless: false, isolatedCache: true });
  });
  test("partial and divergent comparisons never use just the adjacent diff", async () => {
    for (const options of [{ stale: true }, { truncated: true }]) {
      const result = await stackSelection(pipeline, "fixture", github(options));
      expect(result?.paths).toBeUndefined();
    }
  });
});

describe("native stack selection races and upstream errors", () => {
  test("returns undefined cleanly when stackSelection receives a non-PR ref", async () => {
    const fetchSpy = vi.fn();
    await expect(
      stackSelection(
        { ...pipeline, ref: "refs/heads/feature" },
        "fixture",
        fetchSpy,
      ),
    ).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("treats mid-restack MergeStackChangedError on non-main branch as superseded", async () => {
    const baseHandler = github();
    await expect(
      stackSelection(pipeline, "fixture", (input) => {
        const path = new URL(input instanceof Request ? input.url : input)
          .pathname;
        if (path.endsWith("/stacks/3")) {
          return Promise.resolve(
            Response.json({
              number: 3,
              open: true,
              base: branch("main", "d".repeat(40)),
              pull_requests: [
                {
                  number: 11,
                  head: branch("parent", parent),
                  base: branch("main", "d".repeat(40)),
                  user: { login: "shepherdjerred" },
                  state: "open",
                  merged_at: null,
                },
                {
                  number: 12,
                  head: branch("top", top),
                  base: branch("parent", "f".repeat(40)),
                  user: { login: "shepherdjerred" },
                  state: "open",
                  merged_at: null,
                },
              ],
            }),
          );
        }
        return baseHandler(input);
      }),
    ).rejects.toThrow(StackSelectionSupersededError);
  });

  test("treats stack 404 mid-lookup on non-main branch as superseded", async () => {
    const baseHandler = github();
    await expect(
      stackSelection(pipeline, "fixture", (input) => {
        const path = new URL(input instanceof Request ? input.url : input)
          .pathname;
        if (path.endsWith("/stacks/3")) {
          return Promise.resolve(new Response("not found", { status: 404 }));
        }
        return baseHandler(input);
      }),
    ).rejects.toThrow(StackSelectionSupersededError);
  });

  test("translates transient GitHub 5xx, 429, and network failures to UpstreamLookupError", async () => {
    await expect(
      stackSelection(
        pipeline,
        "fixture",
        async () => new Response("bad gateway", { status: 502 }),
      ),
    ).rejects.toThrow(UpstreamLookupError);
    await expect(
      stackSelection(
        pipeline,
        "fixture",
        async () =>
          new Response("rate limited", {
            status: 429,
            headers: { "retry-after": "30" },
          }),
      ),
    ).rejects.toThrow(UpstreamLookupError);
    await expect(
      stackSelection(pipeline, "fixture", () =>
        Promise.reject(new TypeError("network reset")),
      ),
    ).rejects.toThrow(UpstreamLookupError);

    // Non-transient 401 auth failure remains a plain Error, not UpstreamLookupError.
    let authError: unknown;
    try {
      await stackSelection(
        pipeline,
        "fixture",
        async () => new Response("unauthorized", { status: 401 }),
      );
    } catch (error: unknown) {
      authError = error;
    }
    expect(authError).toBeInstanceOf(Error);
    expect(authError).not.toBeInstanceOf(UpstreamLookupError);
  });
});
