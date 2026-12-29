import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AGENT_IDENTITY_HEADER,
  decodeAgentIdentityHeader,
} from "@shepherdjerred/agent-identity/schema";
import { describe, expect, test } from "vitest";

const entrypoint = fileURLToPath(
  new URL("../../../src/index.ts", import.meta.url),
);
const fixtureToken = "fixture-support-token";
const sessionId = "support-test-thread";
const writeArgs = ["--expected-revision", "7", "--request-id", "test-claim"];

function reply(data: unknown): Response {
  return Response.json([{ result: { data } }]);
}

function refusal(code: string, httpStatus: number): Response {
  return Response.json(
    [
      {
        error: {
          message: fixtureToken,
          code: -32_603,
          data: { code, httpStatus },
        },
      },
    ],
    { status: httpStatus },
  );
}

async function run(
  args: string[],
  url: URL,
  agent = true,
  token: string | null = fixtureToken,
) {
  const environment = {
    ...Bun.env,
    SUPPORT_AGENT_TOKEN: token ?? undefined,
    AGENT_KEY: undefined,
    AGENT_KIND: undefined,
    AGENT_HARNESS: undefined,
    TRACKER_ACTOR_KEY: undefined,
    TRACKER_ACTOR_KIND: undefined,
    TRACKER_ACTOR_HARNESS: undefined,
    CODEX_THREAD_ID: agent ? sessionId : undefined,
    CLAUDE_CODE_SESSION_ID: undefined,
    GROK_SESSION_ID: undefined,
    ANTIGRAVITY_CONVERSATION_ID: undefined,
    ANTIGRAVITY_TRAJECTORY_ID: undefined,
    MUSE_SESSION_ID: undefined,
    AGENT_LAUNCH_ID: undefined,
  };
  const child = Bun.spawn(
    ["bun", entrypoint, "support", ...args, "--url", url.origin],
    {
      env: environment,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      windowsHide: true,
    },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    child.stdout.text(),
    child.stderr.text(),
  ]);
  return { code, stdout, stderr };
}

describe("toolkit support", () => {
  test("requires an explicit token for a custom Support URL", async () => {
    let requested = false;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        requested = true;
        return reply({});
      },
    });
    try {
      const result = await run(["whoami", "--json"], server.url, false, null);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        "Set SUPPORT_AGENT_TOKEN for a custom Support URL.",
      );
      expect(requested).toBe(false);
    } finally {
      await server.stop(true);
    }
  });

  test("forwards list filters and watch cursor and returns JSON with no native session", async () => {
    const calls: {
      procedure: string;
      input: unknown;
      auth: string | null;
      actor: string | null;
    }[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        calls.push({
          procedure: url.pathname,
          input: JSON.parse(url.searchParams.get("input") ?? "{}") as unknown,
          auth: request.headers.get("authorization"),
          actor: request.headers.get(AGENT_IDENTITY_HEADER),
        });
        return reply({ items: [], nextCursor: 8 });
      },
    });
    try {
      const list = await run(
        [
          "list",
          "--product",
          "scout",
          "--filter",
          "drafts",
          "--limit",
          "4",
          "--json",
        ],
        server.url,
        false,
      );
      const watch = await run(
        ["watch", "SUP-429", "--cursor", "7", "--once", "--json"],
        server.url,
        false,
      );
      expect(list).toEqual({
        code: 0,
        stdout: '{"items":[],"nextCursor":8}\n',
        stderr: "",
      });
      expect(watch).toEqual(list);
      expect(calls).toEqual([
        {
          procedure: "/trpc/list",
          input: { 0: { product: "scout", filter: "drafts", limit: 4 } },
          auth: `Bearer ${fixtureToken}`,
          actor: null,
        },
        {
          procedure: "/trpc/watch",
          input: { 0: { id: "SUP-429", cursor: 7 } },
          auth: `Bearer ${fixtureToken}`,
          actor: null,
        },
      ]);
    } finally {
      await server.stop(true);
    }
  });

  test("sends the native agent identity and keeps draft evidence separate from its body", async () => {
    const scratch = await mkdtemp(path.join(tmpdir(), "toolkit-support-"));
    const bodyFile = path.join(scratch, "reply.md");
    const evidenceFile = path.join(scratch, "sources.json");
    const evidence = [{ path: "docs/setup.md", revision: "20a16fc" }];
    await Promise.all([
      Bun.write(bodyFile, "Try the new channel filter.\n"),
      Bun.write(evidenceFile, JSON.stringify(evidence)),
    ]);
    const calls: unknown[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const header = request.headers.get(AGENT_IDENTITY_HEADER);
        calls.push({
          method: request.method,
          procedure: new URL(request.url).pathname,
          identity: header === null ? null : decodeAgentIdentityHeader(header),
          payload: await request.json(),
        });
        return reply({ id: "SUP-429", revision: 8 });
      },
    });
    try {
      const result = await run(
        [
          "draft",
          "SUP-429",
          ...writeArgs,
          "--body-file",
          bodyFile,
          "--topic",
          "Channel filters",
          "--evidence-file",
          evidenceFile,
          "--json",
        ],
        server.url,
      );
      expect(result).toEqual({
        code: 0,
        stdout: `{"id":"SUP-429","revision":8,"reviewUrl":"${server.url.origin}/?case=SUP-429"}\n`,
        stderr: "",
      });
      expect(calls).toEqual([
        {
          method: "POST",
          procedure: "/trpc/draft",
          identity: {
            key: `codex:${sessionId}`,
            name: "codex",
            kind: "agent",
            metadata: { harness: "codex", sessionId },
          },
          payload: {
            0: {
              id: "SUP-429",
              expectedRevision: 7,
              requestId: "test-claim",
              body: "Try the new channel filter.",
              topic: "Channel filters",
              evidence,
            },
          },
        },
      ]);
    } finally {
      await server.stop(true);
      await rm(scratch, { recursive: true, force: true });
    }
  });
});

describe("toolkit support failures", () => {
  test("reports conflicts and denials without echoing server response text", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        return request.method === "GET"
          ? refusal("FORBIDDEN", 403)
          : refusal("CONFLICT", 409);
      },
    });
    try {
      const denied = await run(["view", "SUP-429", "--json"], server.url);
      const conflict = await run(
        ["claim", "SUP-429", ...writeArgs],
        server.url,
      );
      expect(denied).toMatchObject({ code: 1, stdout: "" });
      expect(denied.stderr).toContain("Support API denied access.");
      expect(conflict).toMatchObject({ code: 1, stdout: "" });
      expect(conflict.stderr).toContain(
        "Support revision or request ID conflict.",
      );
      expect(denied.stderr + conflict.stderr).not.toContain(fixtureToken);
    } finally {
      await server.stop(true);
    }
  });

  test("rejects invalid arguments and unattributed writes before a request", async () => {
    let calls = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        calls += 1;
        return reply({});
      },
    });
    try {
      const badFlag = await run(
        ["view", "SUP-429", "--state", "resolved"],
        server.url,
      );
      const noRevision = await run(
        ["claim", "SUP-429", "--request-id", "test-claim"],
        server.url,
      );
      const noAgent = await run(
        ["claim", "SUP-429", ...writeArgs],
        server.url,
        false,
      );
      const send = await run(["send", "SUP-429"], server.url);
      expect(badFlag).toMatchObject({ code: 1, stdout: "" });
      expect(noRevision).toMatchObject({ code: 1, stdout: "" });
      expect(noAgent).toMatchObject({ code: 1, stdout: "" });
      expect(noAgent.stderr).toContain("require a native agent session");
      expect(send).toMatchObject({ code: 1, stdout: "" });
      expect(calls).toBe(0);
    } finally {
      await server.stop(true);
    }
  });
});
