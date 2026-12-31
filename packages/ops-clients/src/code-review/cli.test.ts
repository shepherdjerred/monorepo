import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { cli } from "./cli.ts";

const SAMPLE_MONOREPO_ENVELOPE = {
  key: "monorepo",
  generatedAt: "2026-12-30T19:00:00.000Z",
  receivedAt: "2026-12-30T19:00:05.000Z",
  stale: false,
  data: {
    codeReview: {
      enabled: true,
      coordinatorObserved: true,
      coordinatorRunning: true,
      coordinatorProcessedCount: 142,
      activeProvidersCount: 2,
      readyProvidersCount: 1,
      coolingDownProvidersCount: 1,
      outcomes7d: {
        clean: 40,
        priorRound: 20,
        threadsResolved: 10,
        quotaExempt: 2,
        providerTimeout: 3,
        allSkipped: 5,
        blockingFindings: 15,
        p0Veto: 3,
        reviewWithdrawn: 2,
      },
      medianDurationSeconds7d: 85.4,
      p95DurationSeconds7d: 210.2,
      providers: [
        {
          id: "standby-bot",
          displayName: "Standby Bot",
          tier: "paid",
          configuredWeight: 0,
          targetShareRatio: null,
          currentSmoothWeight: 0,
          status: "standby",
          cooldownUntil: null,
          assignments7d: 0,
          completed7d: 0,
          usageLimited7d: 0,
          timedOut7d: 0,
          skipped7d: 0,
          cooldowns7d: 0,
        },
        {
          id: "codex-free",
          displayName: "Codex Free",
          tier: "free",
          configuredWeight: 3,
          targetShareRatio: 0.6,
          currentSmoothWeight: 1.5,
          status: "ready",
          cooldownUntil: null,
          assignments7d: 60,
          completed7d: 54,
          usageLimited7d: 2,
          timedOut7d: 3,
          skipped7d: 1,
          cooldowns7d: 1,
        },
        {
          id: "gemini-free",
          displayName: "Gemini Free",
          tier: "free",
          configuredWeight: 2,
          targetShareRatio: 0.4,
          currentSmoothWeight: -0.5,
          status: "cooldown",
          cooldownUntil: "2026-12-30T20:30:00.000Z",
          assignments7d: 40,
          completed7d: 30,
          usageLimited7d: 8,
          timedOut7d: 2,
          skipped7d: 0,
          cooldowns7d: 4,
        },
      ],
    },
  },
};

const SAMPLE_OUTCOMES_24H_SERIES = {
  preset: "pr-code-review-outcomes",
  range: "24h",
  title: "PR code review gate outcomes",
  unit: "count",
  stepSeconds: 3600,
  start: 1_798_570_800,
  end: 1_798_657_200,
  series: [
    {
      name: "clean",
      points: [
        [1_798_570_800, 3.2],
        [1_798_574_400, 4.8],
      ],
    },
    {
      name: "prior-round",
      points: [
        [1_798_570_800, 2],
        [1_798_574_400, 3],
      ],
    },
    {
      name: "blocking-findings",
      points: [[1_798_574_400, 2]],
    },
    {
      name: "p0-veto",
      points: [[1_798_574_400, 1]],
    },
  ],
};

let activeServer: ReturnType<typeof Bun.serve> | undefined;

afterEach(async () => {
  if (activeServer !== undefined) {
    await activeServer.stop(true);
    activeServer = undefined;
  }
});

function startMockHub(
  handler: (req: Request, url: URL) => Response | Promise<Response>,
): string {
  activeServer = Bun.serve({
    port: 0,
    fetch(req) {
      return handler(req, new URL(req.url));
    },
  });
  return `http://127.0.0.1:${String(activeServer.port)}`;
}

async function captureStdout(run: () => Promise<void>): Promise<string> {
  let output = "";
  const originalWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk: string | Uint8Array): boolean => {
    output +=
      typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
    return true;
  };
  try {
    await run();
  } finally {
    process.stdout.write = originalWrite;
  }
  return output;
}

describe("toolkit code-review CLI", () => {
  test("prints usage for --help, -h, and missing subcommand", async () => {
    for (const sub of [undefined, "--help", "-h", "help"] as const) {
      const out = await captureStdout(() => cli(sub, []));
      expect(out).toContain("toolkit code-review status");
      expect(out).toContain("toolkit code-review providers");
      expect(out).toContain("toolkit code-review outcomes");
    }
  });

  test("renders status text with coordinator, pool, 24h and 7d outcomes, and freshness", async () => {
    const baseUrl = startMockHub((_req, url) => {
      if (url.pathname === "/api/v1/ops/facets/monorepo") {
        return Response.json(SAMPLE_MONOREPO_ENVELOPE);
      }
      if (
        url.pathname === "/api/v1/ops/series" &&
        url.searchParams.get("preset") === "pr-code-review-outcomes" &&
        url.searchParams.get("range") === "24h"
      ) {
        return Response.json(SAMPLE_OUTCOMES_24H_SERIES);
      }
      return new Response("Not Found", { status: 404 });
    });

    const out = await captureStdout(() => cli("status", ["--url", baseUrl]));
    expect(out).toContain(
      "Code Review Status  updated=2026-12-30T19:00:00.000Z (fresh)",
    );
    expect(out).toContain("Gate: enabled  Coordinator: running processed=142");
    expect(out).toContain("Pool: ready=1/2  coolingDown=1  configured=3");
    expect(out).toContain(
      "Turnaround (7d): median=1m25s  p95=3m30s  assignments=100",
    );
    expect(out).toContain(
      "Outcomes (24h): total=16 pass=13 (clean=8 prior-round=5",
    );
    expect(out).toContain("blocked=3 (findings=2 p0-veto=1 withdrawn=0)");
    expect(out).toContain(
      "Outcomes (7d): total=100 pass=80 (clean=40 prior-round=20",
    );
    expect(out).toContain("blocked=20 (findings=15 p0-veto=3 withdrawn=2)");
    expect(out).toContain("saved=20%");
  });

  test("status degrades gracefully when 24h series is unavailable and supports --json", async () => {
    const baseUrl = startMockHub((_req, url) => {
      if (url.pathname === "/api/v1/ops/facets/monorepo") {
        return Response.json(SAMPLE_MONOREPO_ENVELOPE);
      }
      return new Response("Prometheus down", { status: 503 });
    });

    const textOut = await captureStdout(() =>
      cli("status", ["--url", baseUrl]),
    );
    expect(textOut).toContain("Outcomes (24h): unavailable");

    const jsonOut = await captureStdout(() =>
      cli("status", ["--url", baseUrl, "--json"]),
    );
    const parsed = z
      .object({
        generatedAt: z.string(),
        stale: z.boolean(),
        outcomes24h: z.null(),
        codeReview: z.object({ readyProvidersCount: z.number() }),
      })
      .parse(JSON.parse(jsonOut));
    expect(parsed.generatedAt).toBe("2026-12-30T19:00:00.000Z");
    expect(parsed.stale).toBe(false);
    expect(parsed.outcomes24h).toBeNull();
    expect(parsed.codeReview.readyProvidersCount).toBe(1);
  });

  test("renders sorted providers and supports --status filtering and --json", async () => {
    const baseUrl = startMockHub(() => Response.json(SAMPLE_MONOREPO_ENVELOPE));

    const out = await captureStdout(() => cli("providers", ["--url", baseUrl]));
    const lines = out.trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("Codex Free (codex-free, free) [ready]");
    expect(lines[0]).toContain("assignments7d=60 (60%)");
    expect(lines[1]).toContain(
      "Gemini Free (gemini-free, free) [cooldown until=2026-12-30T20:30:00.000Z]",
    );
    expect(lines[1]).toContain("cooldowns7d=4");
    expect(lines[2]).toContain("Standby Bot (standby-bot, paid) [standby]");

    const filteredJson = await captureStdout(() =>
      cli("providers", ["--url", baseUrl, "--status", "cooldown", "--json"]),
    );
    const parsed = z
      .object({
        totalAssignments7d: z.number(),
        providers: z.array(z.object({ id: z.string() })),
      })
      .parse(JSON.parse(filteredJson));
    expect(parsed.totalAssignments7d).toBe(100);
    expect(parsed.providers.map((p) => p.id)).toEqual(["gemini-free"]);
  });

  test("renders 7d and 24h outcomes in text and --json", async () => {
    const baseUrl = startMockHub((_req, url) => {
      if (url.pathname === "/api/v1/ops/facets/monorepo") {
        return Response.json(SAMPLE_MONOREPO_ENVELOPE);
      }
      if (url.pathname === "/api/v1/ops/series") {
        return Response.json(SAMPLE_OUTCOMES_24H_SERIES);
      }
      return new Response("Not Found", { status: 404 });
    });

    const out7d = await captureStdout(() =>
      cli("outcomes", ["--url", baseUrl]),
    );
    expect(out7d).toContain("Code Review Gate Outcomes (7d)");
    expect(out7d).toContain(
      "Summary: total=100  passed=80  blocked=20  prior-round-saved=20%",
    );
    expect(out7d).toContain("clean:             40");
    expect(out7d).toContain("p0-veto:           3");

    const out24hJson = await captureStdout(() =>
      cli("outcomes", ["--url", baseUrl, "--range", "24h", "--json"]),
    );
    const parsed = z
      .object({
        range: z.string(),
        outcomes: z.object({
          clean: z.number(),
          priorRound: z.number(),
          p0Veto: z.number(),
        }),
        summary: z.object({
          total: z.number(),
          passed: z.number(),
          blocked: z.number(),
          priorRoundSavedPct: z.number(),
        }),
      })
      .parse(JSON.parse(out24hJson));
    expect(parsed.range).toBe("24h");
    expect(parsed.outcomes.clean).toBe(8);
    expect(parsed.outcomes.priorRound).toBe(5);
    expect(parsed.outcomes.p0Veto).toBe(1);
    expect(parsed.summary).toEqual({
      total: 16,
      passed: 13,
      blocked: 3,
      priorRoundSavedPct: 31,
    });
  });

  test("rejects unknown subcommands, invalid flags, and missing codeReview data", async () => {
    await expect(cli("bogus", [])).rejects.toThrow(
      "Unknown code-review subcommand: bogus",
    );
    await expect(cli("outcomes", ["--range", "30d"])).rejects.toThrow(
      'Invalid --range "30d"',
    );
    await expect(cli("providers", ["--status", "broken"])).rejects.toThrow(
      'Invalid --status "broken"',
    );

    const emptyHubUrl = startMockHub(() =>
      Response.json({
        key: "monorepo",
        generatedAt: null,
        receivedAt: null,
        stale: true,
        data: null,
      }),
    );
    await expect(cli("status", ["--url", emptyHubUrl])).rejects.toThrow(
      "No code-review telemetry in the latest Monorepo snapshot yet.",
    );
  });
});
