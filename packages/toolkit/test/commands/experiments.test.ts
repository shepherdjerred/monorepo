import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REQUEST_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TOKEN = "fixture-experiments-token";
const ENTRYPOINT = fileURLToPath(
  new URL("../../src/index.ts", import.meta.url),
);
const HUB_URL = `https://hub.tailnet-1a49.ts.net/experiments/${ID}`;

const SUMMARY = {
  id: ID,
  revision: 2,
  title: "Compare CI cancellation paths",
  owner: "Operator",
  status: "running",
  reviewDate: "2026-11-26",
  createdAt: "2026-11-26T18:00:00Z",
  updatedAt: "2026-11-26T18:01:00Z",
  startedAt: "2026-11-26T18:01:00Z",
  decidedAt: null,
  isDue: true,
  decision: null,
};

const PLAN = {
  change: "Use the new wait path",
  hypothesis: "The new path returns sooner",
  scope: "CI CLI only",
  successCriteria: "The current verdict remains accurate",
  measurementMethod: "Compare the captured CLI outputs",
  baseline: "",
  guardrails: "",
};

const RECORD = {
  ...SUMMARY,
  plan: PLAN,
  originalPlan: PLAN,
  originalReviewDate: SUMMARY.reviewDate,
  timeline: [],
};

async function run(
  args: string[],
  url: URL,
  input?: string,
  extraEnv: Record<string, string | undefined> = {},
) {
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries({
    ...Bun.env,
    EXPERIMENTS_MACHINE_TOKEN: TOKEN,
    ...extraEnv,
  })) {
    if (value !== undefined) entries.set(key, value);
  }
  const env = Object.fromEntries(entries);
  const child = Bun.spawn(
    ["bun", ENTRYPOINT, "experiments", ...args, "--url", url.origin],
    {
      env,
      stdin: input === undefined ? "ignore" : new Blob([input]),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

describe("toolkit experiments", () => {
  test("passes filters and returns canonical Hub URLs", async () => {
    const requests: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        requests.push(request.url);
        return Response.json({ items: [SUMMARY] });
      },
    });
    try {
      const result = await run(
        ["list", "--view", "due", "--q", "cancellation", "--json"],
        server.url,
      );
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(result.stdout.trim()).toBe(
        JSON.stringify({ items: [{ ...SUMMARY, url: HUB_URL }] }),
      );
      expect(requests).toEqual([
        `${server.url.origin}/api/v1/experiments?view=due&q=cancellation`,
      ]);
    } finally {
      await server.stop(true);
    }
  });

  test("reads evidence from stdin and sends the revision and request ID", async () => {
    const requests: {
      path: string;
      method: string;
      authenticated: boolean;
      body: unknown;
    }[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        requests.push({
          path: new URL(request.url).pathname,
          method: request.method,
          authenticated:
            request.headers.get("authorization") === `Bearer ${TOKEN}`,
          body: await request.json(),
        });
        return Response.json(RECORD);
      },
    });
    try {
      const evidence = { note: "Both paths returned the same verdict." };
      const result = await run(
        [
          "evidence",
          ID,
          "--expected-revision",
          "1",
          "--request-id",
          REQUEST_ID,
          "--file",
          "-",
          "--json",
        ],
        server.url,
        JSON.stringify(evidence),
      );
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(result.stdout.trim()).toContain(`"url":"${HUB_URL}"`);
      expect(requests).toEqual([
        {
          path: `/api/v1/experiments/${ID}/evidence`,
          method: "POST",
          authenticated: true,
          body: { ...evidence, expectedRevision: 1, requestId: REQUEST_ID },
        },
      ]);
    } finally {
      await server.stop(true);
    }
  });

  test("exits nonzero for a refused write and redacts any echoed token", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.json(
          { code: "conflict", error: `Revision changed (${TOKEN}).` },
          { status: 409 },
        );
      },
    });
    try {
      const result = await run(
        ["start", ID, "--expected-revision", "1", "--json"],
        server.url,
      );
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain(
        "Experiments API request failed (409). Revision changed ([redacted]).",
      );
      expect(result.stderr).not.toContain(TOKEN);
    } finally {
      await server.stop(true);
    }
  });
});

describe("toolkit experiments create --start and owner defaulting", () => {
  test("create defaults owner from session actor when omitted and allows --owner override", async () => {
    const bodies: unknown[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        bodies.push(await request.json());
        return Response.json(
          {
            ...RECORD,
            revision: 1,
            status: "draft",
            startedAt: null,
            originalPlan: null,
            originalReviewDate: null,
            isDue: false,
          },
          { status: 201 },
        );
      },
    });
    const cleanActorEnv: Record<string, string | undefined> = {
      AGENT_KEY: undefined,
      AGENT_KIND: undefined,
      AGENT_NAME: undefined,
      TRACKER_ACTOR_KEY: "claude:11111111-1111-4111-8111-111111111111",
      TRACKER_ACTOR_KIND: "agent",
      TRACKER_ACTOR_NAME: "claude",
    };
    try {
      const payload = {
        title: "Reduce SSD write amplification",
        reviewDate: "2026-12-07",
        plan: PLAN,
      };
      const defaultResult = await run(
        ["create", "--file", "-", "--request-id", REQUEST_ID, "--json"],
        server.url,
        JSON.stringify(payload),
        cleanActorEnv,
      );
      expect(defaultResult).toMatchObject({ code: 0, stderr: "" });
      expect(bodies[0]).toMatchObject({
        title: payload.title,
        owner: "claude:11111111-1111-4111-8111-111111111111",
        requestId: REQUEST_ID,
      });

      const overrideResult = await run(
        [
          "create",
          "--file",
          "-",
          "--owner",
          "Jerred",
          "--request-id",
          REQUEST_ID,
          "--json",
        ],
        server.url,
        JSON.stringify(payload),
        cleanActorEnv,
      );
      expect(overrideResult).toMatchObject({ code: 0, stderr: "" });
      expect(bodies[1]).toMatchObject({ owner: "Jerred" });
    } finally {
      await server.stop(true);
    }
  });
});

describe("toolkit experiments create --start", () => {
  test("create --start validates plan locally before calling the server", async () => {
    let calls = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        calls += 1;
        return Response.json(RECORD);
      },
    });
    try {
      const result = await run(
        ["create", "--start", "--owner", "Operator", "--file", "-", "--json"],
        server.url,
        JSON.stringify({
          title: "Incomplete trial",
          plan: { change: "Only a change" },
        }),
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        "Cannot --start an incomplete experiment plan",
      );
      expect(result.stderr).toContain("Hypothesis");
      expect(result.stderr).toContain("Review date");
      expect(calls).toBe(0);
    } finally {
      await server.stop(true);
    }
  });

  test("create --start creates draft and immediately starts it", async () => {
    const requests: { path: string; method: string; body: unknown }[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        const body = await request.json();
        requests.push({ path, method: request.method, body });
        if (path === "/api/v1/experiments") {
          return Response.json(
            {
              ...RECORD,
              revision: 1,
              status: "draft",
              startedAt: null,
              originalPlan: null,
              originalReviewDate: null,
              isDue: false,
            },
            { status: 201 },
          );
        }
        return Response.json(RECORD);
      },
    });
    try {
      const result = await run(
        [
          "create",
          "--start",
          "--owner",
          "Operator",
          "--file",
          "-",
          "--request-id",
          REQUEST_ID,
          "--json",
        ],
        server.url,
        JSON.stringify({
          title: "Speed up Woodpecker verify",
          reviewDate: "2026-12-07",
          plan: PLAN,
        }),
      );
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(JSON.parse(result.stdout)).toMatchObject({
        id: ID,
        status: "running",
        revision: 2,
        url: HUB_URL,
      });
      expect(requests).toHaveLength(2);
      expect(requests[0]).toMatchObject({
        path: "/api/v1/experiments",
        method: "POST",
      });
      expect(requests[1]).toMatchObject({
        path: `/api/v1/experiments/${ID}/start`,
        method: "POST",
        body: { expectedRevision: 1 },
      });
    } finally {
      await server.stop(true);
    }
  });

  test("create --start surfaces resume details if start fails after create", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/api/v1/experiments") {
          return Response.json(
            {
              ...RECORD,
              revision: 1,
              status: "draft",
              startedAt: null,
              originalPlan: null,
              originalReviewDate: null,
              isDue: false,
            },
            { status: 201 },
          );
        }
        return Response.json(
          { code: "unavailable", error: "Temporary error" },
          { status: 503 },
        );
      },
    });
    try {
      const result = await run(
        ["create", "--start", "--owner", "Operator", "--file", "-", "--json"],
        server.url,
        JSON.stringify({
          title: "Speed up Woodpecker verify",
          reviewDate: "2026-12-07",
          plan: PLAN,
        }),
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(ID);
      expect(result.stderr).toContain(HUB_URL);
      expect(result.stderr).toContain(
        `toolkit experiments start ${ID} --expected-revision 1`,
      );
    } finally {
      await server.stop(true);
    }
  });
});

describe("toolkit experiments inline flags", () => {
  test("supports inline flags for link, evidence, and review", async () => {
    const requests: { path: string; body: unknown }[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        requests.push({
          path: new URL(request.url).pathname,
          body: await request.json(),
        });
        return Response.json(RECORD);
      },
    });
    try {
      const linkTracker = await run(
        [
          "link",
          ID,
          "--expected-revision",
          "2",
          "--tracker",
          "AI-42",
          "--request-id",
          REQUEST_ID,
          "--json",
        ],
        server.url,
      );
      expect(linkTracker).toMatchObject({ code: 0, stderr: "" });

      const linkFlag = await run(
        [
          "link",
          ID,
          "--expected-revision",
          "3",
          "--flag",
          "scout/prod:dares_enabled",
          "--request-id",
          REQUEST_ID,
          "--json",
        ],
        server.url,
      );
      expect(linkFlag).toMatchObject({ code: 0, stderr: "" });

      const evidence = await run(
        [
          "evidence",
          ID,
          "--expected-revision",
          "4",
          "--note",
          "Median CI duration dropped from 12m to 8m.",
          "--link-url",
          "https://github.com/shepherdjerred/monorepo/pull/5850",
          "--label",
          "PR #5850",
          "--request-id",
          REQUEST_ID,
          "--json",
        ],
        server.url,
      );
      expect(evidence).toMatchObject({ code: 0, stderr: "" });

      const review = await run(
        [
          "review",
          ID,
          "--expected-revision",
          "5",
          "--outcome",
          "extend",
          "--rationale",
          "Need 2 more days of traffic.",
          "--review-date",
          "2026-12-10",
          "--request-id",
          REQUEST_ID,
          "--json",
        ],
        server.url,
      );
      expect(review).toMatchObject({ code: 0, stderr: "" });

      expect(requests).toEqual([
        {
          path: `/api/v1/experiments/${ID}/link`,
          body: {
            link: { kind: "tracker", issue: "AI-42" },
            expectedRevision: 2,
            requestId: REQUEST_ID,
          },
        },
        {
          path: `/api/v1/experiments/${ID}/link`,
          body: {
            link: {
              kind: "flag",
              deployment: "scout/prod",
              key: "dares_enabled",
            },
            expectedRevision: 3,
            requestId: REQUEST_ID,
          },
        },
        {
          path: `/api/v1/experiments/${ID}/evidence`,
          body: {
            note: "Median CI duration dropped from 12m to 8m.",
            link: {
              kind: "url",
              label: "PR #5850",
              url: "https://github.com/shepherdjerred/monorepo/pull/5850",
            },
            expectedRevision: 4,
            requestId: REQUEST_ID,
          },
        },
        {
          path: `/api/v1/experiments/${ID}/review`,
          body: {
            outcome: "extend",
            rationale: "Need 2 more days of traffic.",
            reviewDate: "2026-12-10",
            expectedRevision: 5,
            requestId: REQUEST_ID,
          },
        },
      ]);
    } finally {
      await server.stop(true);
    }
  });

  test("rejects mixing --file with inline flags", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.json(RECORD);
      },
    });
    try {
      const result = await run(
        [
          "review",
          ID,
          "--expected-revision",
          "2",
          "--file",
          "-",
          "--outcome",
          "keep",
          "--rationale",
          "Met criteria",
        ],
        server.url,
        JSON.stringify({ outcome: "keep", rationale: "Met criteria" }),
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        "Pass either --file or inline flags, not both.",
      );
    } finally {
      await server.stop(true);
    }
  });
});
