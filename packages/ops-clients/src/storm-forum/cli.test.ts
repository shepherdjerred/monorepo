import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseStormForumArgs } from "./args.ts";
import { handleStormForumCommand } from "./cli.ts";
import type { StormForumFetch } from "./client.ts";

const API_KEY = "synthetic-key";

const THREAD = {
  thread_id: 41,
  node_id: 7,
  title: "Harvest fair",
  username: "Alex",
  reply_count: 1,
  post_date: 1_700_000_000,
  last_post_date: 1_700_000_600,
  first_post_id: 90,
  sticky: false,
  discussion_open: true,
  view_url: "https://ts-mc.net/threads/harvest-fair.41/",
};
const POST = {
  post_id: 91,
  thread_id: 41,
  username: "Steve",
  post_date: 1_700_000_600,
  last_edit_date: 0,
  message: "[B]See you there[/B]",
  view_url: "https://ts-mc.net/posts/91/",
};
const PAGINATION = { current_page: 1, last_page: 3, total: 55 };

/** Everything the command wrote to stdout since the last reset. */
const stdout: string[] = [];

type Call = { readonly url: string; readonly init: RequestInit };

function fakeForum(...responses: readonly (Response | Error)[]) {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetchFn: StormForumFetch = (url, init) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (next === undefined) throw new Error("unexpected request");
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  const resolveCredentials = vi.fn(() =>
    Promise.resolve({ STORM_FORUM_API_KEY: API_KEY }),
  );
  return { calls, deps: { resolveCredentials, fetchFn } };
}

function printed(spy: { readonly mock: { readonly calls: unknown[][] } }) {
  return spy.mock.calls.map((call) => String(call[0])).join("\n");
}

function printedJson(): unknown {
  return JSON.parse(stdout.join(""));
}

beforeEach(() => {
  stdout.length = 0;
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(console, "error").mockReturnValue();
  process.exitCode = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

describe("parseStormForumArgs", () => {
  it("rejects missing, unknown and malformed arguments", () => {
    const rejected: readonly (readonly [string, string[]])[] = [
      ["delete", ["41"]],
      ["nodes", ["extra"]],
      ["threads", ["--forum", "../users"]],
      ["read", []],
      ["read", ["41", "--post", "91"]],
      ["post", ["--forum", "7", "--title", "Hi"]],
      ["post", ["--forum", "7", "--title", "x".repeat(151), "--message", "m"]],
      ["reply", ["41", "--message", "  "]],
      ["reply", ["41", "--message", "m", "--title", "t"]],
      ["edit", ["0", "--message", "m"]],
      ["nodes", ["--url", "https://attacker.example"]],
    ];
    for (const [command, args] of rejected) {
      expect(parseStormForumArgs(command, args)).toMatchObject({ ok: false });
    }
  });
});

describe("toolkit storm-forum", () => {
  it("prints help and argument errors without resolving the credential", async () => {
    const { deps } = fakeForum();
    await handleStormForumCommand(undefined, [], deps);
    await handleStormForumCommand("post", ["--help"], deps);
    expect(process.exitCode).toBe(0);
    await handleStormForumCommand("delete", ["41"], deps);
    expect(process.exitCode).toBe(2);
    expect(deps.resolveCredentials).not.toHaveBeenCalled();
  });

  it("lists nodes with the key in the XF-Api-Key header only", async () => {
    const { calls, deps } = fakeForum(
      Response.json({
        tree_map: {},
        nodes: [
          {
            node_id: 7,
            title: "News",
            node_name: "news",
            description: "",
            node_type_id: "Forum",
            parent_node_id: 1,
          },
        ],
      }),
    );
    await handleStormForumCommand("nodes", ["--json"], deps);
    expect(calls[0]?.url).toBe("https://ts-mc.net/api/nodes/");
    expect(new Headers(calls[0]?.init.headers).get("XF-Api-Key")).toBe(API_KEY);
    expect(calls[0]?.init.redirect).toBe("manual");
    expect(printedJson()).toMatchObject({
      nodes: [{ id: 7, name: "news", title: "News" }],
    });
  });

  it("lists sticky threads first and reports pages", async () => {
    const { calls, deps } = fakeForum(
      Response.json({
        threads: [THREAD],
        sticky: [{ ...THREAD, thread_id: 2, sticky: true }],
        pagination: PAGINATION,
      }),
    );
    await handleStormForumCommand(
      "threads",
      ["--forum", "7", "--page", "2", "--json"],
      deps,
    );
    expect(calls[0]?.url).toBe("https://ts-mc.net/api/forums/7/threads?page=2");
    expect(printedJson()).toMatchObject({
      threads: [{ id: 2, sticky: true }, { id: 41 }],
      lastPage: 3,
    });
  });

  it("reads a thread page and a single post", async () => {
    const page = fakeForum(
      Response.json({ thread: THREAD, posts: [POST], pagination: PAGINATION }),
    );
    await handleStormForumCommand("read", ["41"], page.deps);
    expect(page.calls[0]?.url).toBe(
      "https://ts-mc.net/api/threads/41/?with_posts=1&page=1",
    );
    expect(stdout.join("")).toContain("[B]See you there[/B]");

    stdout.length = 0;
    const single = fakeForum(
      Response.json({ post: POST }),
      Response.json({ thread: THREAD }),
    );
    await handleStormForumCommand(
      "read",
      ["--post", "91", "--json"],
      single.deps,
    );
    expect(printedJson()).toMatchObject({
      thread: { title: "Harvest fair" },
      posts: [{ id: 91, author: "Steve", editedAt: null }],
    });
  });

  it("sends each write as one form-encoded POST", async () => {
    const message = "Line one\n[B]50% off & more[/B] – fin";
    const cases = [
      {
        args: ["post", "--forum", "7", "--title", "Hi", "--message", message],
        response: { success: true, thread: THREAD },
        path: "threads/",
        form: { node_id: "7", title: "Hi", message },
        output: { threadId: 41, postId: 90 },
      },
      {
        args: ["reply", "41", "--message", message],
        response: { success: true, post: POST },
        path: "posts/",
        form: { thread_id: "41", message },
        output: { threadId: 41, postId: 91 },
      },
      {
        args: ["edit", "91", "--message", message],
        response: { success: true, post: POST },
        path: "posts/91/",
        form: { message },
        output: { threadId: 41, postId: 91 },
      },
    ];
    for (const testCase of cases) {
      stdout.length = 0;
      const { calls, deps } = fakeForum(Response.json(testCase.response));
      const [command, ...args] = testCase.args;
      await handleStormForumCommand(command, [...args, "--json"], deps);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe(`https://ts-mc.net/api/${testCase.path}`);
      expect(calls[0]?.init.method).toBe("POST");
      const body = calls[0]?.init.body;
      expect(body).toBeInstanceOf(URLSearchParams);
      if (body instanceof URLSearchParams) {
        expect(Object.fromEntries(body)).toEqual(testCase.form);
      }
      expect(printedJson()).toMatchObject(testCase.output);
    }
  });

  it("shows XenForo's own error and never the key", async () => {
    const { deps } = fakeForum(
      Response.json(
        {
          errors: [
            {
              code: "no_permission",
              message: "You do not have permission to do that.",
              params: [],
            },
          ],
        },
        { status: 403 },
      ),
    );
    await handleStormForumCommand("reply", ["41", "--message", "hi"], deps);
    const output = printed(vi.mocked(console.error));
    expect(output).toBe(
      "Error: XenForo HTTP 403: You do not have permission to do that. (no_permission)",
    );
    expect(output).not.toContain(API_KEY);
    expect(process.exitCode).toBe(2);
  });

  it("warns that a write may have applied when the outcome is unknown", async () => {
    const outcomes = [
      new Error("The operation timed out"),
      new Response("<html>Bad gateway</html>", { status: 502 }),
      Response.json({ success: true }),
    ];
    for (const outcome of outcomes) {
      vi.mocked(console.error).mockClear();
      const { calls, deps } = fakeForum(outcome);
      await handleStormForumCommand("reply", ["41", "--message", "hi"], deps);
      expect(calls).toHaveLength(1);
      expect(printed(vi.mocked(console.error))).toContain(
        "may have been applied",
      );
      expect(process.exitCode).toBe(2);
    }
  });
});
