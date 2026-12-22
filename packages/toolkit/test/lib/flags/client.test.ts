import { expect, test } from "vitest";
import {
  parseFlagsCommandArgs,
  resolveFlagsMachineToken,
} from "#handlers/flags/index.ts";
import { flagsBaseUrl, runFlags, type FlagsIo } from "#lib/flags/client.ts";
import type { FlagsExceptionsResponse } from "@shepherdjerred/feature-flags/flags-wire.ts";

const TOKEN = "super-secret-token";

function capture(fetchImpl: FlagsIo["fetch"], token?: string) {
  const out: string[] = [];
  const err: string[] = [];
  const io: FlagsIo = {
    fetch: fetchImpl,
    stdout: (line) => {
      out.push(line);
    },
    stderr: (line) => {
      err.push(line);
    },
    readFile: async () =>
      JSON.stringify({
        deployment: "scout/prod",
        expectedRevision: 4,
        flags: [
          {
            type: "boolean",
            key: "dares_enabled",
            default: true,
            rollouts: [],
          },
        ],
      }),
    baseUrl: "https://flags.example.test",
    token,
  };
  return {
    io,
    text: () => [...out, ...err].join("\n"),
  };
}

/** A procedure's result as tRPC's HTTP link receives it. */
function result(data: unknown): Response {
  return Response.json({ result: { data } });
}

/** A refused call as tRPC's HTTP link receives it. */
function refusal(httpStatus: number, code: string, message: string): Response {
  return Response.json(
    { error: { message, code: -32_004, data: { code, httpStatus } } },
    { status: httpStatus },
  );
}

test("rejects a flags URL that carries credentials", () => {
  expect(() => flagsBaseUrl("https://user:secret@flags.example.test")).toThrow(
    /credentials/u,
  );
  expect(flagsBaseUrl("https://flags.example.test/unused")).toBe(
    "https://flags.example.test",
  );
});

test("deployments --json prints the document list and sends no token", async () => {
  let authorization: string | null = "unset";
  let actor: string | null = "unset";
  const { io, text } = capture(async (input, init) => {
    authorization = new Headers(init?.headers).get("authorization");
    actor = new Headers(init?.headers).get("x-flags-actor");
    expect(input.origin).toBe("https://flags.example.test");
    expect(input.pathname).toBe("/trpc/deployments.list");
    return result([{ id: "scout/prod", revision: 1, flagCount: 2 }]);
  });
  const code = await runFlags(["deployments"], io, {
    json: true,
    file: undefined,
  });
  expect(code).toBe(0);
  expect(authorization).toBeNull();
  expect(actor).toBeNull();
  expect(JSON.parse(text())).toEqual({
    deployments: [{ id: "scout/prod", revision: 1, flagCount: 2 }],
  });
  expect(text()).not.toContain(TOKEN);
});

test("get requires a deployment and a flag", async () => {
  const { io, text } = capture(async () =>
    refusal(500, "INTERNAL_SERVER_ERROR", "no"),
  );
  const code = await runFlags(["get", "scout/prod"], io, {
    json: true,
    file: undefined,
  });
  expect(code).toBe(1);
  expect(text()).toContain("Usage:");
});

test("get names the deployment and key, and a refusal prints its status", async () => {
  let input: unknown;
  const { io, text } = capture(async (url) => {
    input = JSON.parse(url.searchParams.get("input") ?? "null");
    return refusal(404, "NOT_FOUND", "FLAG_NOT_FOUND");
  });
  const code = await runFlags(["get", "scout/prod", "nope"], io, {
    json: false,
    file: undefined,
  });
  expect(code).toBe(1);
  expect(input).toEqual({ deployment: "scout/prod", key: "nope" });
  expect(text()).toBe('flags 404: {"error":"FLAG_NOT_FOUND"}');
});

test("human apply sends the service origin and no login or token", async () => {
  let authorization: string | null = "unset";
  let origin: string | null = null;
  let login: string | null = null;
  let body: unknown;
  const { io, text } = capture(async (input, init) => {
    const headers = new Headers(init?.headers);
    authorization = headers.get("authorization");
    origin = headers.get("origin");
    login = headers.get("tailscale-user-login");
    expect(input.pathname).toBe("/trpc/deployments.applyFlags");
    expect(init?.method).toBe("POST");
    body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    return result({ kind: "saved", revision: 5 });
  });
  const code = await runFlags(["apply"], io, {
    json: false,
    file: "reviewed.json",
  });
  expect(code).toBe(0);
  expect(authorization).toBeNull();
  expect(origin).toBe("https://flags.example.test");
  expect(login).toBeNull();
  expect(body).toEqual({
    deployment: "scout/prod",
    expectedRevision: 4,
    flags: [
      { type: "boolean", key: "dares_enabled", default: true, rollouts: [] },
    ],
  });
  expect(text()).toBe("revised to 5");
});

test("apply conflict exits 2 and does not print the machine token", async () => {
  let authorization = "";
  let actor: string | null = null;
  const { io, text } = capture(async (_input, init) => {
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    actor = new Headers(init?.headers).get("x-flags-actor");
    return result({
      kind: "conflict",
      revision: 9,
      flags: [
        { type: "boolean", key: "dares_enabled", default: false, rollouts: [] },
      ],
    });
  }, TOKEN);
  const code = await runFlags(["apply"], io, {
    json: false,
    file: "reviewed.json",
  });
  expect(code).toBe(2);
  expect(authorization).toBe(`Bearer ${TOKEN}`);
  expect(actor).toBe("toolkit");
  expect(text()).toContain("revision conflict at 9");
  expect(text()).not.toContain(TOKEN);
});

test("a clean diff exits 0 and a drifted diff exits 1", async () => {
  const clean = capture(async () =>
    result({
      deployments: [
        { id: "scout/prod", missing: [], extra: [], drift: [], invalid: [] },
      ],
    }),
  );
  expect(
    await runFlags(["diff"], clean.io, { json: true, file: undefined }),
  ).toBe(0);
  const drifted = capture(async () =>
    result({
      deployments: [
        {
          id: "scout/prod",
          missing: [],
          extra: [],
          drift: [{ key: "dares_enabled" }],
          invalid: [],
        },
      ],
    }),
  );
  expect(
    await runFlags(["diff"], drifted.io, { json: false, file: undefined }),
  ).toBe(1);
  expect(drifted.text()).toContain("dares_enabled");
});

test("diff names invalid live values and their schema issues", async () => {
  const invalid = capture(async () =>
    result({
      deployments: [
        {
          id: "delivery/prod",
          missing: [],
          extra: [],
          drift: [{ key: "delivery-lease-seconds" }],
          invalid: [
            {
              key: "delivery-lease-seconds",
              value: "30",
              issues: [
                { path: "", message: "Too small: expected number to be >=60" },
              ],
            },
            {
              key: "delivery-enabled-environments",
              value: '["a",""]',
              issues: [{ path: "/1", message: "Too small" }],
            },
          ],
        },
      ],
    }),
  );
  expect(
    await runFlags(["diff"], invalid.io, { json: false, file: undefined }),
  ).toBe(1);
  expect(invalid.text()).toBe(
    [
      "delivery/prod\tmissing 0\textra 0\tdrift delivery-lease-seconds\tinvalid delivery-lease-seconds,delivery-enabled-environments",
      "  delivery-lease-seconds: Too small: expected number to be >=60",
      "  delivery-enabled-environments /1: Too small",
    ].join("\n"),
  );
  const onlyInvalid = capture(async () =>
    result({
      deployments: [
        {
          id: "delivery/prod",
          missing: [],
          extra: [],
          drift: [],
          invalid: [
            {
              key: "delivery-lease-seconds",
              value: "30",
              issues: [{ path: "", message: "Too small" }],
            },
          ],
        },
      ],
    }),
  );
  expect(
    await runFlags(["diff"], onlyInvalid.io, { json: true, file: undefined }),
  ).toBe(1);
});

test("apply prints each refused value and writes nothing", async () => {
  const { io, text } = capture(async () =>
    result({
      kind: "invalid",
      issues: [
        {
          key: "delivery-lease-seconds",
          path: "",
          message: "Too small: expected number to be >=60",
        },
        { key: "mail-settings", path: "/retentionDays", message: "Too small" },
      ],
    }),
  );
  const code = await runFlags(["apply"], io, {
    json: false,
    file: "reviewed.json",
  });
  expect(code).toBe(1);
  expect(text()).toBe(
    [
      "invalid flag values; nothing was written:",
      "  delivery-lease-seconds: Too small: expected number to be >=60",
      "  mail-settings /retentionDays: Too small",
    ].join("\n"),
  );
});

test("--machine resolves FLAGS_MACHINE_TOKEN through the broker when unset", async () => {
  const saved = Bun.env["FLAGS_MACHINE_TOKEN"];
  try {
    Reflect.deleteProperty(Bun.env, "FLAGS_MACHINE_TOKEN");
    const calls: (readonly string[])[] = [];
    const resolved = await resolveFlagsMachineToken(true, async (names) => {
      calls.push(names);
      Bun.env["FLAGS_MACHINE_TOKEN"] = "brokered-flags-token";
    });
    expect(calls).toEqual([["FLAGS_MACHINE_TOKEN"]]);
    expect(resolved).toBe("brokered-flags-token");

    const second = await resolveFlagsMachineToken(true, async () => {
      throw new Error("ambient token must skip broker");
    });
    expect(second).toBe("brokered-flags-token");
    expect(await resolveFlagsMachineToken(false)).toBeUndefined();
  } finally {
    if (saved === undefined) {
      Reflect.deleteProperty(Bun.env, "FLAGS_MACHINE_TOKEN");
    } else {
      Bun.env["FLAGS_MACHINE_TOKEN"] = saved;
    }
  }
});

const FIXED_NOW = () => new Date("2026-12-22T18:00:00Z");

const SAMPLE_EXCEPTIONS: FlagsExceptionsResponse = {
  items: [
    {
      deployment: "media/prod",
      catalog: "media",
      stage: "prod",
      key: "media-personal-discord-enabled",
      purpose: "Enable personal Discord notifications.",
      owner: "media",
      liveState: "off",
      betaState: null,
      exception: {
        status: "implementing",
        reason: "Discord app provisioning pending.",
        issue: "AI-300",
        enableWhen: "Provision bot and verify DM delivery.",
        reviewBy: "2026-12-07",
      },
    },
    {
      deployment: "scout/prod",
      catalog: "scout",
      stage: "prod",
      key: "ai_reports_enabled",
      purpose: "Enable Scout AI report generation.",
      owner: "scout",
      liveState: "targeted",
      betaState: "on",
      exception: {
        status: "product_review",
        reason: "Ready for product sign-off.",
        issue: "AI-442",
        enableWhen: "Owner approves output quality in beta.",
        reviewBy: "2026-12-01",
        whereToTest: "Run /report in beta guild\tand check embed",
      },
    },
    {
      deployment: "scout/prod",
      catalog: "scout",
      stage: "prod",
      key: "ai_reports_unlimited",
      purpose: "Grant operator unlimited AI reports.",
      owner: "scout",
      liveState: "targeted",
      betaState: "targeted",
      exception: {
        status: "entitlement",
        reason: "Operator-only permanent entitlement.",
      },
    },
    {
      deployment: "scout/prod",
      catalog: "scout",
      stage: "prod",
      key: "scout_client_ingestion",
      purpose: "Ingest desktop client match telemetry.",
      owner: "scout",
      liveState: "off",
      betaState: "on",
      exception: {
        status: "rollout_gated",
        reason: "Awaiting live experiment readout.",
        issue: "AI-553",
        enableWhen: "Experiment meets latency target.",
        reviewBy: "2026-12-22",
        experimentId: "11111111-1111-4111-8111-111111111111",
      },
    },
    {
      deployment: "streambot/prod",
      catalog: "streambot",
      stage: "prod",
      key: "streambot-voice-router",
      purpose: "Route voice commands through router.",
      owner: "streambot",
      liveState: "off",
      betaState: null,
      exception: {
        status: "rollout_gated",
        reason: "Staged rollout overdue.",
        issue: "AI-610",
        enableWhen: "Rollout checks pass.",
        reviewBy: "2026-12-10",
      },
    },
  ],
};

test("exceptions prints a tab-separated table with whereToTest preferred over reason", async () => {
  let pathname = "";
  const { io, text } = capture(async (input) => {
    pathname = input.pathname;
    return result(SAMPLE_EXCEPTIONS);
  });
  const code = await runFlags(["exceptions"], io, {
    json: false,
    file: undefined,
  });
  expect(code).toBe(0);
  expect(pathname).toBe("/trpc/exceptions");
  expect(text()).toBe(
    [
      "deployment\tkey\tstatus\tliveState\tbetaState\tissue\treviewBy\twhereToTest/reason",
      "media/prod\tmedia-personal-discord-enabled\timplementing\toff\t-\tAI-300\t2026-12-07\tDiscord app provisioning pending.",
      "scout/prod\tai_reports_enabled\tproduct_review\ttargeted\ton\tAI-442\t2026-12-01\tRun /report in beta guild and check embed",
      "scout/prod\tai_reports_unlimited\tentitlement\ttargeted\ttargeted\t-\t-\tOperator-only permanent entitlement.",
      "scout/prod\tscout_client_ingestion\trollout_gated\toff\ton\tAI-553\t2026-12-22\tAwaiting live experiment readout.",
      "streambot/prod\tstreambot-voice-router\trollout_gated\toff\t-\tAI-610\t2026-12-10\tStaged rollout overdue.",
    ].join("\n"),
  );
});

test("exceptions supports --status, --deployment, and --json", async () => {
  const { io, text } = capture(async () => result(SAMPLE_EXCEPTIONS));
  const code = await runFlags(["exceptions"], io, {
    json: true,
    file: undefined,
    status: "entitlement",
    deployment: "scout/prod",
  });
  expect(code).toBe(0);
  expect(JSON.parse(text())).toEqual({
    items: [SAMPLE_EXCEPTIONS.items[2]],
  });
});

test("exceptions --overdue filters strictly to alerting exceptions with reviewBy < today UTC", async () => {
  const { io, text } = capture(async () => result(SAMPLE_EXCEPTIONS));
  const code = await runFlags(["exceptions"], io, {
    json: true,
    file: undefined,
    overdue: true,
    now: FIXED_NOW,
  });
  expect(code).toBe(0);
  // Excludes product_review (non-alerting despite 2026-12-01), entitlement (no reviewBy),
  // and scout_client_ingestion (reviewBy === today, not strictly < today).
  expect(JSON.parse(text())).toEqual({
    items: [SAMPLE_EXCEPTIONS.items[0], SAMPLE_EXCEPTIONS.items[4]],
  });
});

test("review defaults to --status product_review when neither --status nor --overdue is set", async () => {
  const { io, text } = capture(async () => result(SAMPLE_EXCEPTIONS));
  const code = await runFlags(["review"], io, {
    json: true,
    file: undefined,
  });
  expect(code).toBe(0);
  expect(JSON.parse(text())).toEqual({
    items: [SAMPLE_EXCEPTIONS.items[1]],
  });
});

test("review respects explicit --status and --overdue without forcing product_review", async () => {
  const withOverdue = capture(async () => result(SAMPLE_EXCEPTIONS));
  expect(
    await runFlags(["review"], withOverdue.io, {
      json: true,
      file: undefined,
      overdue: true,
      now: FIXED_NOW,
    }),
  ).toBe(0);
  expect(JSON.parse(withOverdue.text())).toEqual({
    items: [SAMPLE_EXCEPTIONS.items[0], SAMPLE_EXCEPTIONS.items[4]],
  });

  const withStatus = capture(async () => result(SAMPLE_EXCEPTIONS));
  expect(
    await runFlags(["review"], withStatus.io, {
      json: true,
      file: undefined,
      status: "implementing",
      deployment: "media/prod",
    }),
  ).toBe(0);
  expect(JSON.parse(withStatus.text())).toEqual({
    items: [SAMPLE_EXCEPTIONS.items[0]],
  });
});

test("exceptions rejects invalid --status and invalid --deployment before calling the API", async () => {
  let called = false;
  const badStatus = capture(async () => {
    called = true;
    return result(SAMPLE_EXCEPTIONS);
  });
  expect(
    await runFlags(["exceptions"], badStatus.io, {
      json: false,
      file: undefined,
      status: "bogus_status",
    }),
  ).toBe(1);
  expect(called).toBe(false);
  expect(badStatus.text()).toContain('invalid --status "bogus_status"');
  expect(badStatus.text()).toContain("product_review");

  const badDeployment = capture(async () => {
    called = true;
    return result(SAMPLE_EXCEPTIONS);
  });
  expect(
    await runFlags(["exceptions"], badDeployment.io, {
      json: false,
      file: undefined,
      deployment: "not-a-deployment",
    }),
  ).toBe(1);
  expect(called).toBe(false);
  expect(badDeployment.text()).toContain("deployment id must be catalog/stage");
});

test("exceptions prints a clean empty message in text mode and empty items array in --json mode", async () => {
  const textEmpty = capture(async () => result(SAMPLE_EXCEPTIONS));
  expect(
    await runFlags(["exceptions"], textEmpty.io, {
      json: false,
      file: undefined,
      status: "parked",
    }),
  ).toBe(0);
  expect(textEmpty.text()).toBe("no matching exceptions");

  const jsonEmpty = capture(async () => result(SAMPLE_EXCEPTIONS));
  expect(
    await runFlags(["exceptions"], jsonEmpty.io, {
      json: true,
      file: undefined,
      status: "parked",
    }),
  ).toBe(0);
  expect(JSON.parse(jsonEmpty.text())).toEqual({ items: [] });
});

test("help usage lists exceptions and review, and handler parses their CLI options", async () => {
  const { io, text } = capture(async () =>
    refusal(500, "INTERNAL_SERVER_ERROR", "unused"),
  );
  expect(await runFlags(["--help"], io, { json: false, file: undefined })).toBe(
    0,
  );
  expect(text()).toContain("toolkit flags exceptions");
  expect(text()).toContain("toolkit flags review");

  const parsed = parseFlagsCommandArgs("exceptions", [
    "--status",
    "rollout_gated",
    "--deployment",
    "scout/prod",
    "--overdue",
    "--json",
  ]);
  expect(parsed.positionals).toEqual(["exceptions"]);
  expect(parsed.options).toEqual({
    json: true,
    file: undefined,
    status: "rollout_gated",
    deployment: "scout/prod",
    overdue: true,
  });

  const helpParsed = parseFlagsCommandArgs("review", ["--help"]);
  expect(helpParsed.helpOnly).toBe(true);
  expect(helpParsed.positionals).toEqual(["--help"]);
});
