import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REQUEST_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TOKEN = "fixture-experiments-token";
const ENTRYPOINT = fileURLToPath(
  new URL("../../src/index.ts", import.meta.url),
);
const TRPC = "/api/v1/experiments/trpc";

/** A tRPC answer for one unbatched call. */
function answer(data: unknown): Response {
  return Response.json({ result: { data } });
}

function refusal(httpStatus: number, code: string, message: string): Response {
  return Response.json(
    { error: { message, code: -32_603, data: { code, httpStatus } } },
    { status: httpStatus },
  );
}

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
  evidenceCount: 2,
  lastEvidenceAt: "2026-11-26T18:05:00Z",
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
      windowsHide: true,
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
        return answer({ items: [SUMMARY] });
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
      expect(JSON.parse(result.stdout)).toMatchObject({
        items: [
          {
            id: ID,
            evidenceCount: 2,
            lastEvidenceAt: "2026-11-26T18:05:00Z",
          },
        ],
      });
      expect(requests).toEqual([
        `${server.url.origin}${TRPC}/experiments.list?input=${encodeURIComponent(
          JSON.stringify({ view: "due", q: "cancellation" }),
        )}`,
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
        return answer(RECORD);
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
          path: `${TRPC}/experiments.evidence`,
          method: "POST",
          authenticated: true,
          body: {
            id: ID,
            input: { ...evidence, expectedRevision: 1, requestId: REQUEST_ID },
          },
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
        return refusal(409, "CONFLICT", `Revision changed (${TOKEN}).`);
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

const DRAFT = {
  ...RECORD,
  revision: 1,
  status: "draft",
  startedAt: null,
  originalPlan: null,
  originalReviewDate: null,
  isDue: false,
};

const CREATE_PAYLOAD = {
  title: "Speed up Woodpecker verify",
  reviewDate: "2026-12-07",
  plan: PLAN,
};

const ACTOR_ENV: Record<string, string | undefined> = {
  AGENT_KEY: undefined,
  AGENT_KIND: undefined,
  AGENT_NAME: undefined,
  TRACKER_ACTOR_KEY: "claude:11111111-1111-4111-8111-111111111111",
  TRACKER_ACTOR_KIND: "agent",
  TRACKER_ACTOR_NAME: "claude",
};

type Call = { procedure: string; body: unknown };

/** A tRPC server that records each procedure call and answers via `respond`. */
function recordingServer(respond: (procedure: string) => Response) {
  const calls: Call[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const procedure = new URL(request.url).pathname.slice(TRPC.length + 1);
      calls.push({ procedure, body: await request.json() });
      return respond(procedure);
    },
  });
  return { server, calls };
}

describe("toolkit experiments create owner defaulting", () => {
  test("defaults owner from the session actor and lets --owner override it", async () => {
    const { server, calls } = recordingServer(() => answer(DRAFT));
    try {
      const defaulted = await run(
        ["create", "--file", "-", "--request-id", REQUEST_ID, "--json"],
        server.url,
        JSON.stringify(CREATE_PAYLOAD),
        ACTOR_ENV,
      );
      expect(defaulted).toMatchObject({ code: 0, stderr: "" });
      expect(calls[0]).toMatchObject({
        procedure: "experiments.create",
        body: {
          title: CREATE_PAYLOAD.title,
          owner: "claude:11111111-1111-4111-8111-111111111111",
          requestId: REQUEST_ID,
        },
      });

      const overridden = await run(
        ["create", "--file", "-", "--owner", "Jerred", "--json"],
        server.url,
        JSON.stringify(CREATE_PAYLOAD),
        ACTOR_ENV,
      );
      expect(overridden).toMatchObject({ code: 0, stderr: "" });
      expect(calls[1]).toMatchObject({ body: { owner: "Jerred" } });
    } finally {
      await server.stop(true);
    }
  });
});

describe("toolkit experiments create --start", () => {
  test("validates the plan locally before calling the server", async () => {
    const { server, calls } = recordingServer(() => answer(RECORD));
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
      expect(calls).toHaveLength(0);
    } finally {
      await server.stop(true);
    }
  });

  test("creates the draft and immediately starts it", async () => {
    const { server, calls } = recordingServer((procedure) =>
      answer(procedure === "experiments.create" ? DRAFT : RECORD),
    );
    try {
      const result = await run(
        ["create", "--start", "--owner", "Operator", "--file", "-", "--json"],
        server.url,
        JSON.stringify(CREATE_PAYLOAD),
      );
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(JSON.parse(result.stdout)).toMatchObject({
        id: ID,
        status: "running",
        revision: 2,
        url: HUB_URL,
      });
      expect(calls.map((call) => call.procedure)).toEqual([
        "experiments.create",
        "experiments.start",
      ]);
      expect(calls[1]).toMatchObject({
        body: { id: ID, input: { expectedRevision: 1 } },
      });
    } finally {
      await server.stop(true);
    }
  });

  test("surfaces resume details when start fails after create", async () => {
    const { server } = recordingServer((procedure) =>
      procedure === "experiments.create"
        ? answer(DRAFT)
        : refusal(503, "SERVICE_UNAVAILABLE", "Temporary error"),
    );
    try {
      const result = await run(
        ["create", "--start", "--owner", "Operator", "--file", "-", "--json"],
        server.url,
        JSON.stringify(CREATE_PAYLOAD),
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

function runInlineMutation(url: URL, revision: string, ...flags: string[]) {
  return run(
    [
      ...flags.slice(0, 1),
      ID,
      "--expected-revision",
      revision,
      ...flags.slice(1),
      "--request-id",
      REQUEST_ID,
      "--json",
    ],
    url,
  );
}

function expectedWrite(revision: number, input: object) {
  return {
    id: ID,
    input: { ...input, expectedRevision: revision, requestId: REQUEST_ID },
  };
}

describe("toolkit experiments inline flags", () => {
  test("builds link, evidence, and review writes without --file", async () => {
    const { server, calls } = recordingServer(() => answer(RECORD));
    try {
      const results = [
        await runInlineMutation(server.url, "2", "link", "--tracker", "AI-42"),
        await runInlineMutation(
          server.url,
          "3",
          "link",
          "--flag",
          "scout/prod:dares_enabled",
        ),
        await runInlineMutation(
          server.url,
          "4",
          "evidence",
          "--note",
          "Median CI duration dropped from 12m to 8m.",
          "--link-url",
          "https://github.com/shepherdjerred/monorepo/pull/5850",
          "--label",
          "PR #5850",
        ),
        await runInlineMutation(
          server.url,
          "5",
          "review",
          "--outcome",
          "extend",
          "--rationale",
          "Need 2 more days of traffic.",
          "--review-date",
          "2026-12-10",
        ),
      ];
      for (const result of results) {
        expect(result).toMatchObject({ code: 0, stderr: "" });
      }
      expect(calls).toEqual([
        {
          procedure: "experiments.link",
          body: expectedWrite(2, { link: { kind: "tracker", issue: "AI-42" } }),
        },
        {
          procedure: "experiments.link",
          body: expectedWrite(3, {
            link: {
              kind: "flag",
              deployment: "scout/prod",
              key: "dares_enabled",
            },
          }),
        },
        {
          procedure: "experiments.evidence",
          body: expectedWrite(4, {
            note: "Median CI duration dropped from 12m to 8m.",
            link: {
              kind: "url",
              label: "PR #5850",
              url: "https://github.com/shepherdjerred/monorepo/pull/5850",
            },
          }),
        },
        {
          procedure: "experiments.review",
          body: expectedWrite(5, {
            outcome: "extend",
            rationale: "Need 2 more days of traffic.",
            reviewDate: "2026-12-10",
          }),
        },
      ]);
    } finally {
      await server.stop(true);
    }
  });
});

describe("toolkit experiments --link entity-ref shorthand", () => {
  test("supports canonical --link <entity-ref> on link and evidence", async () => {
    const { server, calls } = recordingServer(() => answer(RECORD));
    const cases: readonly {
      revision: number;
      flags: readonly string[];
      procedure: string;
      input: object;
    }[] = [
      {
        revision: 2,
        flags: ["link", "--link", "AI-42"],
        procedure: "experiments.link",
        input: { link: { kind: "tracker", issue: "AI-42" } },
      },
      {
        revision: 3,
        flags: ["link", "--link", "INC-45"],
        procedure: "experiments.link",
        input: {
          link: {
            kind: "url",
            label: "INC-45",
            url: "https://hub.tailnet-1a49.ts.net/incidents/INC-45",
          },
        },
      },
      {
        revision: 4,
        flags: ["evidence", "--note", "Landed fix in PR", "--link", "PR-7895"],
        procedure: "experiments.evidence",
        input: {
          note: "Landed fix in PR",
          link: {
            kind: "url",
            label: "PR #7895",
            url: "https://github.com/shepherdjerred/monorepo/pull/7895",
          },
        },
      },
      {
        revision: 5,
        flags: ["link", "--link", "go/foo", "--label", "Runbook"],
        procedure: "experiments.link",
        input: {
          link: {
            kind: "url",
            label: "Runbook",
            url: "https://go.tailnet-1a49.ts.net/foo",
          },
        },
      },
    ];
    try {
      for (const entry of cases) {
        const result = await runInlineMutation(
          server.url,
          String(entry.revision),
          ...entry.flags,
        );
        expect(result).toMatchObject({ code: 0, stderr: "" });
      }
      expect(calls).toEqual(
        cases.map(({ revision, procedure, input }) => ({
          procedure,
          body: expectedWrite(revision, input),
        })),
      );
    } finally {
      await server.stop(true);
    }
  });

  test("rejects invalid or mixed --link flags", async () => {
    const { server, calls } = recordingServer(() => answer(RECORD));
    try {
      const [invalid, mixed] = await Promise.all([
        run(
          ["link", ID, "--expected-revision", "2", "--link", "not-an-entity"],
          server.url,
        ),
        run(
          [
            "link",
            ID,
            "--expected-revision",
            "2",
            "--link",
            "AI-42",
            "--tracker",
            "AI-42",
          ],
          server.url,
        ),
      ]);
      expect(invalid.code).toBe(1);
      expect(invalid.stderr).toContain("Invalid --link entity reference");
      expect(mixed.code).toBe(1);
      expect(mixed.stderr).toContain("Supply only one link kind");
      expect(calls).toHaveLength(0);
    } finally {
      await server.stop(true);
    }
  });
});

describe("toolkit experiments inline flag conflicts", () => {
  test("rejects mixing --file with inline flags", async () => {
    const { server, calls } = recordingServer(() => answer(RECORD));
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
      expect(calls).toHaveLength(0);
    } finally {
      await server.stop(true);
    }
  });
});

function expectedDiscard(extra: object) {
  return {
    procedure: "experiments.discard",
    body: {
      id: ID,
      input: { ...extra, expectedRevision: 1, requestId: REQUEST_ID },
    },
  };
}

describe("toolkit experiments discard", () => {
  test("discards a draft with or without --reason, via cancel alias, or via --file", async () => {
    const discarded = { ...DRAFT, revision: 2, status: "discarded" };
    const { server, calls } = recordingServer(() => answer(discarded));
    const call = (sub: string, extra: string[], stdin?: string) =>
      run(
        [
          sub,
          ID,
          "--expected-revision",
          "1",
          ...extra,
          "--request-id",
          REQUEST_ID,
          "--json",
        ],
        server.url,
        stdin,
      );
    try {
      const bare = await call("discard", []);
      expect(bare).toMatchObject({ code: 0, stderr: "" });
      expect(JSON.parse(bare.stdout)).toMatchObject({
        id: ID,
        status: "discarded",
        url: HUB_URL,
      });
      for (const result of [
        await call("discard", ["--reason", "Invalid premise"]),
        await call("cancel", ["--reason", "Superseded draft"]),
        await call("discard", ["--file", "-"], '{"reason":"From stdin"}'),
      ]) {
        expect(result).toMatchObject({ code: 0, stderr: "" });
      }
      const mixed = await call(
        "discard",
        ["--file", "-", "--reason", "Both"],
        '{"reason":"Both"}',
      );
      expect(mixed.code).toBe(1);
      expect(mixed.stderr).toContain(
        "Pass either --file or inline flags, not both.",
      );
      expect(calls).toEqual([
        expectedDiscard({}),
        expectedDiscard({ reason: "Invalid premise" }),
        expectedDiscard({ reason: "Superseded draft" }),
        expectedDiscard({ reason: "From stdin" }),
      ]);
    } finally {
      await server.stop(true);
    }
  });
});

describe("toolkit experiments handoff and review evidence waiver", () => {
  test("hands off ownership via --to/--note or --file and accepts EXP-N identifiers", async () => {
    const handedOff = {
      ...RECORD,
      revision: 3,
      owner: "claude:new-session",
    };
    const { server, calls } = recordingServer(() => answer(handedOff));
    try {
      const inline = await run(
        [
          "handoff",
          "exp-14",
          "--to",
          "claude:new-session",
          "--note",
          "Session closing",
          "--expected-revision",
          "2",
          "--request-id",
          REQUEST_ID,
          "--json",
        ],
        server.url,
      );
      expect(inline).toMatchObject({ code: 0, stderr: "" });
      expect(JSON.parse(inline.stdout)).toMatchObject({
        id: ID,
        owner: "claude:new-session",
        url: HUB_URL,
      });

      const fromFile = await run(
        [
          "handoff",
          ID,
          "--expected-revision",
          "3",
          "--request-id",
          REQUEST_ID,
          "--file",
          "-",
          "--json",
        ],
        server.url,
        JSON.stringify({ toOwner: "jerred" }),
      );
      expect(fromFile).toMatchObject({ code: 0, stderr: "" });

      const missingTo = await run(
        ["handoff", ID, "--expected-revision", "3"],
        server.url,
      );
      expect(missingTo.code).toBe(1);
      expect(missingTo.stderr).toContain(
        "Supply --file <path|-> or --to <actor>.",
      );

      expect(calls).toEqual([
        {
          procedure: "experiments.handoff",
          body: {
            id: "EXP-14",
            input: {
              toOwner: "claude:new-session",
              note: "Session closing",
              expectedRevision: 2,
              requestId: REQUEST_ID,
            },
          },
        },
        {
          procedure: "experiments.handoff",
          body: {
            id: ID,
            input: {
              toOwner: "jerred",
              expectedRevision: 3,
              requestId: REQUEST_ID,
            },
          },
        },
      ]);
    } finally {
      await server.stop(true);
    }
  });

  test("passes --waive-evidence on review and rejects it on extend or inconclusive", async () => {
    const { server, calls } = recordingServer(() => answer(RECORD));
    try {
      const waived = await run(
        [
          "review",
          ID,
          "--expected-revision",
          "2",
          "--outcome",
          "revert",
          "--rationale",
          "Immediate rollback",
          "--waive-evidence",
          "Rolled back during outage before metrics settled",
          "--request-id",
          REQUEST_ID,
          "--json",
        ],
        server.url,
      );
      expect(waived).toMatchObject({ code: 0, stderr: "" });
      expect(calls).toEqual([
        {
          procedure: "experiments.review",
          body: {
            id: ID,
            input: {
              outcome: "revert",
              rationale: "Immediate rollback",
              waiveEvidenceReason:
                "Rolled back during outage before metrics settled",
              expectedRevision: 2,
              requestId: REQUEST_ID,
            },
          },
        },
      ]);

      const invalidWaiver = await run(
        [
          "review",
          ID,
          "--expected-revision",
          "2",
          "--outcome",
          "inconclusive",
          "--rationale",
          "No signal",
          "--waive-evidence",
          "Unneeded",
        ],
        server.url,
      );
      expect(invalidWaiver.code).toBe(1);
      expect(invalidWaiver.stderr).toContain(
        "Evidence waiver is only valid for keep or revert decisions",
      );
    } finally {
      await server.stop(true);
    }
  });

  test("surfaces clear 400 validation refusal when review lacks evidence or waiver", async () => {
    const { server } = recordingServer(() =>
      refusal(
        400,
        "BAD_REQUEST",
        'Cannot decide "keep" without at least one recorded evidence entry. Record evidence first or supply waiveEvidenceReason (--waive-evidence).',
      ),
    );
    try {
      const res = await run(
        [
          "review",
          ID,
          "--expected-revision",
          "2",
          "--outcome",
          "keep",
          "--rationale",
          "Premature keep",
        ],
        server.url,
      );
      expect(res.code).toBe(1);
      expect(res.stderr).toContain("Experiments API request failed (400).");
      expect(res.stderr).toContain("--waive-evidence");
    } finally {
      await server.stop(true);
    }
  });
});
