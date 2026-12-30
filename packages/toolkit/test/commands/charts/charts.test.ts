import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { z } from "zod";

const TOOLKIT_BIN = fileURLToPath(
  new URL("../../../src/index.ts", import.meta.url),
);

const YankBodySchema = z.object({
  dryRun: z.boolean(),
  reason: z.string().optional(),
});

const SCOUT_RELEASE = {
  name: "scout-beta",
  version: "2.0.0-100010",
  appVersion: "2.0.0-100010",
  apiVersion: "v2",
  description: "Scout for League of Legends beta",
  urls: ["charts/scout-beta-2.0.0-100010.tgz"],
  digest: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
  created: "2026-12-29T12:00:00Z",
  sizeBytes: 24_576,
  contentFingerprint: "fp-scout-1",
};

const HUB_RELEASE = {
  name: "hub",
  version: "2.0.0-100009",
  appVersion: "2.0.0-100009",
  apiVersion: "v2",
  description: "Homelab operations console",
  urls: ["charts/hub-2.0.0-100009.tgz"],
  digest: "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
  created: "2026-12-28T10:00:00Z",
  sizeBytes: 16_384,
  contentFingerprint: null,
};

const SUMMARY_RESPONSE = {
  chartCount: 2,
  releaseCount: 2,
  totalBytes: 40_960,
  quotaBytes: 8_053_063_680,
  catalogRevision: 42,
  charts: [
    {
      name: "scout-beta",
      kind: "first-party",
      latestVersion: "2.0.0-100010",
      latestAppVersion: "2.0.0-100010",
      description: "Scout for League of Legends beta",
      releaseCount: 1,
      totalBytes: 24_576,
      latestDigest: SCOUT_RELEASE.digest,
      latestContentFingerprint: "fp-scout-1",
      latestCreated: SCOUT_RELEASE.created,
      latestUrl: SCOUT_RELEASE.urls[0],
      releases: [SCOUT_RELEASE],
    },
  ],
};

async function invokeChartsCli(
  argv: readonly string[],
  options?: { origin?: string; env?: Record<string, string | undefined> },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const cmd = ["bun", TOOLKIT_BIN, "charts", ...argv];
  if (options?.origin !== undefined) cmd.push("--url", options.origin);
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries({
    ...Bun.env,
    CHARTS_YANK_TOKEN: undefined,
    ...options?.env,
  })) {
    if (v !== undefined) cleanEnv[k] = v;
  }
  const proc = Bun.spawn(cmd, {
    env: cleanEnv,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdoutPromise = new Response(proc.stdout).text();
  const stderrPromise = new Response(proc.stderr).text();
  const code = await proc.exited;
  return {
    code,
    stdout: await stdoutPromise,
    stderr: await stderrPromise,
  };
}

async function runAgainstChartsServer(
  fetchHandler: (req: Request) => Response | Promise<Response>,
  body: (origin: string) => Promise<void>,
): Promise<void> {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: fetchHandler,
  });
  try {
    await body(server.url.origin);
  } finally {
    await server.stop(true);
  }
}

describe("toolkit charts reads", () => {
  test("prints help for --help", async () => {
    const res = await invokeChartsCli(["--help"]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("toolkit charts list");
    expect(res.stdout).toContain("toolkit charts show");
    expect(res.stdout).toContain("toolkit charts summary");
    expect(res.stdout).toContain("toolkit charts yank");
    expect(res.stdout).toContain("toolkit charts unyank");
  });

  test("list filters by --query and formats JSON and text output", async () => {
    const paths: string[] = [];
    await runAgainstChartsServer(
      (req) => {
        paths.push(new URL(req.url).pathname);
        return Response.json({
          "scout-beta": [SCOUT_RELEASE],
          hub: [HUB_RELEASE],
        });
      },
      async (origin) => {
        const asJson = await invokeChartsCli(
          ["list", "--query", "scout", "--json"],
          {
            origin,
          },
        );
        expect(asJson).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(asJson.stdout)).toEqual({
          "scout-beta": [SCOUT_RELEASE],
        });
        expect(paths[0]).toBe("/api/charts");

        const asText = await invokeChartsCli(["list"], { origin });
        expect(asText.code).toBe(0);
        expect(asText.stdout).toContain(
          "scout-beta latest=2.0.0-100010 app=2.0.0-100010 releases=1",
        );
        expect(asText.stdout).toContain("hub latest=2.0.0-100009");
      },
    );
  });

  test("show inspects a chart and a specific version and handles 404", async () => {
    await runAgainstChartsServer(
      (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/api/charts/scout-beta") {
          return Response.json([SCOUT_RELEASE]);
        }
        if (path === "/api/charts/scout-beta/2.0.0-100010") {
          return Response.json({
            ...SCOUT_RELEASE,
            yanked: true,
            yankedAt: "2026-12-29T13:00:00Z",
            yankReason: "broken template",
          });
        }
        return Response.json(
          { error: "chart 'missing' not found" },
          { status: 404 },
        );
      },
      async (origin) => {
        const byChart = await invokeChartsCli(["show", "scout-beta"], {
          origin,
        });
        expect(byChart.code).toBe(0);
        expect(byChart.stdout).toContain("scout-beta (1 release(s))");
        expect(byChart.stdout).toContain("2.0.0-100010");

        const byVersion = await invokeChartsCli(
          ["show", "scout-beta", "2.0.0-100010"],
          {
            origin,
          },
        );
        expect(byVersion.code).toBe(0);
        expect(byVersion.stdout).toContain("scout-beta@2.0.0-100010 [YANKED]");
        expect(byVersion.stdout).toContain("yankReason=broken template");

        const missing = await invokeChartsCli(["show", "missing"], { origin });
        expect(missing.code).toBe(1);
        expect(missing.stderr).toContain("Charts API returned 404");
      },
    );
  });

  test("summary prints catalog counts, storage usage, and JSON", async () => {
    await runAgainstChartsServer(
      (req) => {
        expect(new URL(req.url).pathname).toBe("/api/summary");
        return Response.json(SUMMARY_RESPONSE);
      },
      async (origin) => {
        const asJson = await invokeChartsCli(["summary", "--json"], { origin });
        expect(asJson).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(asJson.stdout)).toEqual(SUMMARY_RESPONSE);

        const asText = await invokeChartsCli(["summary"], { origin });
        expect(asText.code).toBe(0);
        expect(asText.stdout).toContain("Charts: 2  Releases: 2  Revision: 42");
        expect(asText.stdout).toContain("scout-beta [first-party]");
      },
    );
  });

  test("rejects unknown subcommands", async () => {
    const res = await invokeChartsCli(["bogus"]);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("Unknown charts subcommand: bogus");
  });
});

describe("toolkit charts mutations", () => {
  test("yank defaults to dryRun: true, sends Bearer token, and supports --execute/--force/--reason", async () => {
    const requests: { path: string; auth: string | null; body: unknown }[] = [];
    await runAgainstChartsServer(
      async (req) => {
        const path = new URL(req.url).pathname;
        const body: unknown = await req.json();
        requests.push({
          path,
          auth: req.headers.get("authorization"),
          body,
        });
        const parsed = YankBodySchema.parse(body);
        return Response.json({
          chart: "scout-beta",
          version: "2.0.0-100010",
          dryRun: parsed.dryRun,
          yanked: !parsed.dryRun,
          alreadyYanked: false,
          wouldYank: parsed.dryRun,
          blocked: false,
          reason: parsed.reason,
          archivePreserved: true,
          archiveFilename: "scout-beta-2.0.0-100010.tgz",
          activeReferences: [],
        });
      },
      async (origin) => {
        const noToken = await invokeChartsCli(
          ["yank", "scout-beta", "2.0.0-100010"],
          {
            origin,
          },
        );
        expect(noToken.code).toBe(1);
        expect(noToken.stderr).toContain("CHARTS_YANK_TOKEN is required");
        expect(requests).toHaveLength(0);

        const dryRun = await invokeChartsCli(
          ["yank", "scout-beta", "2.0.0-100010"],
          {
            origin,
            env: { CHARTS_YANK_TOKEN: "yank-secret-token" },
          },
        );
        expect(dryRun.code).toBe(0);
        expect(dryRun.stdout).toContain(
          "[DRY-RUN] scout-beta@2.0.0-100010: would yank",
        );

        const executed = await invokeChartsCli(
          [
            "yank",
            "scout-beta",
            "2.0.0-100010",
            "--reason",
            "broken template",
            "--execute",
            "--force",
            "--json",
          ],
          {
            origin,
            env: { CHARTS_YANK_TOKEN: "yank-secret-token" },
          },
        );
        expect(executed).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(executed.stdout)).toMatchObject({
          dryRun: false,
          yanked: true,
          reason: "broken template",
        });

        expect(requests).toEqual([
          {
            path: "/api/charts/scout-beta/2.0.0-100010/yank",
            auth: "Bearer yank-secret-token",
            body: { dryRun: true, force: false },
          },
          {
            path: "/api/charts/scout-beta/2.0.0-100010/yank",
            auth: "Bearer yank-secret-token",
            body: { dryRun: false, force: true, reason: "broken template" },
          },
        ]);
      },
    );
  });

  test("yank surfaces 409 active references clearly", async () => {
    await runAgainstChartsServer(
      () =>
        Response.json(
          {
            error:
              "refusing to yank scout-beta@2.0.0-100010: 1 active Delivery/Argo reference(s) found",
            code: "chart_referenced",
            activeReferences: [{ source: "argo", target: "scout-beta" }],
          },
          { status: 409 },
        ),
      async (origin) => {
        const res = await invokeChartsCli(
          ["yank", "scout-beta", "2.0.0-100010", "--execute"],
          { origin, env: { CHARTS_YANK_TOKEN: "yank-secret-token" } },
        );
        expect(res.code).toBe(1);
        expect(res.stderr).toContain("Charts API returned 409");
        expect(res.stderr).toContain("argo:scout-beta");
      },
    );
  });

  test("unyank defaults to dryRun: true and applies with --execute", async () => {
    const payloads: unknown[] = [];
    await runAgainstChartsServer(
      async (req) => {
        expect(new URL(req.url).pathname).toBe(
          "/api/charts/scout-beta/2.0.0-100010/unyank",
        );
        expect(req.headers.get("authorization")).toBe(
          "Bearer yank-secret-token",
        );
        const body = YankBodySchema.parse(await req.json());
        payloads.push(body);
        return Response.json({
          chart: "scout-beta",
          version: "2.0.0-100010",
          dryRun: body.dryRun,
          yanked: body.dryRun,
          alreadyActive: false,
          archiveFilename: "scout-beta-2.0.0-100010.tgz",
        });
      },
      async (origin) => {
        const dryRun = await invokeChartsCli(
          ["unyank", "scout-beta", "2.0.0-100010"],
          {
            origin,
            env: { CHARTS_YANK_TOKEN: "yank-secret-token" },
          },
        );
        expect(dryRun.code).toBe(0);
        expect(dryRun.stdout).toContain(
          "[DRY-RUN] scout-beta@2.0.0-100010: would unyank",
        );

        const executed = await invokeChartsCli(
          ["unyank", "scout-beta", "2.0.0-100010", "--execute"],
          { origin, env: { CHARTS_YANK_TOKEN: "yank-secret-token" } },
        );
        expect(executed.code).toBe(0);
        expect(executed.stdout).toContain("scout-beta@2.0.0-100010: unyanked");
        expect(payloads).toEqual([{ dryRun: true }, { dryRun: false }]);
      },
    );
  });
});
