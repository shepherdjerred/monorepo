import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";

const TOOLKIT_BIN = fileURLToPath(
  new URL("../../../src/index.ts", import.meta.url),
);

const FeedJsonSchema = z.object({ items: z.array(z.unknown()) });
const RunJsonSchema = z.object({ id: z.string() });
const SchedulesJsonSchema = z.object({
  schedules: z.array(z.object({ scheduleId: z.string() })),
});
const DigestJsonSchema = z.object({ periodKey: z.string() });

const FEED_ITEM_REPORT = {
  kind: "temporal-report",
  id: "run-link-rot-1",
  href: "/reports/runs/run-link-rot-1",
  occurredAt: "2026-12-30T17:00:00.000Z",
  scheduleId: "link-rot-scan-weekly",
  eyebrow: "Link Check",
  title: "Weekly link-rot scan",
  subject: "[Link Check] 1 broken link fixed",
  headline: "Fixed 1 broken documentation link via auto-PR",
  mailboxFrom: "reports@sjer.red",
  mailboxTo: "jerred@sjer.red",
  verdict: "changed",
  deliveryStatus: "sent",
  prUrl: "https://github.com/shepherdjerred/monorepo/pull/7899",
  autoMergeEnabled: true,
  findingCount: 1,
  actionableFindingCount: 1,
  failedCheckCount: 0,
};

const FEED_ITEM_DIGEST = {
  kind: "ops-digest",
  id: "digest-daily-2026-12-30",
  href: "/reports/digests/daily/2026-12-30",
  occurredAt: "2026-12-30T14:00:00.000Z",
  scheduleId: "ops-digest-daily",
  eyebrow: "Ops Digest",
  title: "Daily ops digest",
  subject: "[Ops Digest] 2026-12-30 — all clear",
  headline: "Homelab healthy, 0 active incidents",
  mailboxFrom: "ops@sjer.red",
  mailboxTo: "jerred@sjer.red",
  verdict: "clear",
  deliveryStatus: "sent",
  findingCount: 0,
  actionableFindingCount: 0,
  failedCheckCount: 0,
};

const OVERVIEW_PAYLOAD = {
  kpis: {
    needsReviewCount: 1,
    autoPrCount7d: 3,
    quietSkips7d: 5,
    freshSchedules: 2,
    totalSchedules: 2,
    pendingIncidentEmails: 0,
    failedIncidentEmails: 0,
  },
  schedules: [
    {
      scheduleId: "link-rot-scan-weekly",
      streamKind: "temporal-report",
      reportType: "link-rot-scan",
      title: "Weekly link-rot scan",
      eyebrow: "Link Check",
      cronLabel: "Sun 09:00 PT",
      cadenceHours: 168,
      graceHours: 6,
      notificationPolicy: "cadence",
      automationMode: "llm-pr-automerge",
      freshness: "fresh",
      latestRun: {
        id: "run-link-rot-1",
        completedAt: "2026-12-30T17:00:00.000Z",
        subject: "[Link Check] 1 broken link fixed",
        headline: "Fixed 1 broken documentation link via auto-PR",
        verdict: "changed",
        deliveryStatus: "sent",
        execution: "complete",
        prUrl: "https://github.com/shepherdjerred/monorepo/pull/7899",
      },
    },
    {
      scheduleId: "ops-digest-daily",
      streamKind: "ops-digest",
      reportType: "ops-digest-daily",
      title: "Daily ops digest",
      eyebrow: "Ops Digest",
      cronLabel: "Daily 06:00 PT",
      cadenceHours: 24,
      graceHours: 2,
      notificationPolicy: "cadence",
      automationMode: "digest",
      freshness: "stale",
      latestRun: null,
    },
  ],
};

const RUN_DETAIL_PAYLOAD = {
  id: "run-link-rot-1",
  subject: "[Link Check] 1 broken link fixed",
  eyebrow: "Link Check",
  mailboxFrom: "reports@sjer.red",
  mailboxTo: "jerred@sjer.red",
  deliveryStatus: "sent",
  messageId: "msg-001",
  acceptedAt: "2026-12-30T17:00:05.000Z",
  receivedAt: "2026-12-30T17:00:01.000Z",
  plainBody: "Plain body text for run-link-rot-1.",
  report: {
    reportRunId: "run-link-rot-1",
    reportType: "link-rot-scan",
    title: "Weekly link-rot scan",
    headline: "Fixed 1 broken documentation link via auto-PR",
    verdict: "changed",
    execution: "complete",
    scheduleId: "link-rot-scan-weekly",
    checks: [
      {
        id: "chk-1",
        label: "Docs link crawl",
        status: "failed",
        summary: "1 dead link found in wiki/guide.md",
      },
    ],
    findings: [
      {
        severity: "warning",
        state: "active",
        summary: "Dead external URL in wiki/guide.md",
      },
    ],
    remediation: {
      outcome: "pr-created",
      prUrl: "https://github.com/shepherdjerred/monorepo/pull/7899",
      branchName: "fix/link-rot-2026-12-30",
      autoMergeEnabled: true,
    },
  },
  recentRuns: [
    {
      id: "run-link-rot-1",
      completedAt: "2026-12-30T17:00:00.000Z",
      verdict: "changed",
      deliveryStatus: "sent",
    },
  ],
};

const DIGEST_DETAIL_PAYLOAD = {
  kind: "daily",
  periodKey: "2026-12-30",
  status: "sent",
  createdAt: "2026-12-30T14:00:00.000Z",
  sentAt: "2026-12-30T14:00:10.000Z",
  subject: "[Ops Digest] 2026-12-30 — all clear",
  mailboxFrom: "ops@sjer.red",
  mailboxTo: "jerred@sjer.red",
  plainBody: "Plain digest body for 2026-12-30.",
  report: {
    kind: "daily",
    periodKey: "2026-12-30",
    periodStart: "2026-12-29T14:00:00.000Z",
    periodEnd: "2026-12-30T14:00:00.000Z",
    status: {
      severity: "ok",
      summary: "All services healthy",
      stale: false,
    },
    attention: [{ severity: "warning", title: "Disk usage at 81% on nas" }],
    needsMe: [{ severity: "info", title: "Review PR #7899" }],
    newSinceLast: [],
    changes: [],
    incidents: {
      opened: 1,
      resolved: 1,
      medianMinutesToResolve: 14,
    },
  },
};

type ExecResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

async function runToolkit(
  args: string[],
  envOverrides?: Record<string, string>,
): Promise<ExecResult> {
  const proc = Bun.spawn(["bun", TOOLKIT_BIN, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    env: {
      ...Bun.env,
      ...envOverrides,
    },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

function startMockHub(): {
  server: ReturnType<typeof Bun.serve>;
  baseUrl: string;
  getLastUrl: () => string;
} {
  let lastRequestUrl = "";
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      lastRequestUrl = `${url.pathname}${url.search}`;
      if (url.pathname === "/api/v1/reports/feed") {
        const tab = url.searchParams.get("tab") ?? "all";
        const items =
          tab === "digests"
            ? [FEED_ITEM_DIGEST]
            : [FEED_ITEM_REPORT, FEED_ITEM_DIGEST];
        return Response.json({ items });
      }
      if (url.pathname === "/api/v1/reports/overview") {
        return Response.json(OVERVIEW_PAYLOAD);
      }
      if (url.pathname === "/api/v1/reports/runs/run-link-rot-1") {
        return Response.json(RUN_DETAIL_PAYLOAD);
      }
      if (url.pathname === "/api/v1/reports/digests/daily/2026-12-30") {
        return Response.json(DIGEST_DETAIL_PAYLOAD);
      }
      return Response.json({ error: "Not found" }, { status: 404 });
    },
  });
  return {
    server,
    baseUrl: `http://127.0.0.1:${String(server.port)}`,
    getLastUrl: () => lastRequestUrl,
  };
}

describe("toolkit reports", () => {
  let hub: ReturnType<typeof startMockHub>;

  beforeAll(() => {
    hub = startMockHub();
  });

  afterAll(async () => {
    await hub.server.stop(true);
  });

  test("prints help for root and subcommands", async () => {
    const rootHelp = await runToolkit(["reports", "--help"]);
    expect(rootHelp.exitCode).toBe(0);
    expect(rootHelp.stdout).toContain("toolkit reports list");
    expect(rootHelp.stdout).toContain("HUB_URL");

    const listHelp = await runToolkit(["reports", "list", "--help"]);
    expect(listHelp.exitCode).toBe(0);
    expect(listHelp.stdout).toContain("toolkit reports digests");
  }, 15_000);

  test("lists reports with filters in text and json modes", async () => {
    const res = await runToolkit([
      "reports",
      "list",
      "--url",
      hub.baseUrl,
      "--tab",
      "reports",
      "--schedule",
      "link-rot-scan-weekly",
      "--verdict",
      "changed",
      "--delivery",
      "sent",
      "--has-pr",
      "--query",
      "broken",
      "--limit",
      "10",
    ]);
    expect(res.exitCode).toBe(0);
    expect(hub.getLastUrl()).toBe(
      "/api/v1/reports/feed?tab=reports&scheduleId=link-rot-scan-weekly&verdict=changed&delivery=sent&hasPr=1&q=broken&limit=10",
    );
    expect(res.stdout).toContain("run-link-rot-1 [temporal-report]");
    expect(res.stdout).toContain("verdict=changed");

    const jsonRes = await runToolkit([
      "reports",
      "list",
      "--url",
      hub.baseUrl,
      "--json",
    ]);
    expect(jsonRes.exitCode).toBe(0);
    const parsed = FeedJsonSchema.parse(JSON.parse(jsonRes.stdout));
    expect(parsed.items).toHaveLength(2);
  }, 15_000);

  test("shows a report run detail, optional --body, --json, and 404 error", async () => {
    const textRes = await runToolkit([
      "reports",
      "show",
      "run-link-rot-1",
      "--url",
      hub.baseUrl,
    ]);
    expect(textRes.exitCode).toBe(0);
    expect(textRes.stdout).toContain(
      "Report run-link-rot-1 [changed] Weekly link-rot scan (link-rot-scan)",
    );
    expect(textRes.stdout).toContain("[check:failed] Docs link crawl");
    expect(textRes.stdout).toContain(
      "[warning/active] Dead external URL in wiki/guide.md",
    );
    expect(textRes.stdout).not.toContain("Plain body text for run-link-rot-1.");

    const bodyRes = await runToolkit([
      "reports",
      "show",
      "run-link-rot-1",
      "--body",
      "--url",
      hub.baseUrl,
    ]);
    expect(bodyRes.exitCode).toBe(0);
    expect(bodyRes.stdout).toContain("Plain body text for run-link-rot-1.");

    const jsonRes = await runToolkit([
      "reports",
      "show",
      "run-link-rot-1",
      "--json",
      "--url",
      hub.baseUrl,
    ]);
    expect(jsonRes.exitCode).toBe(0);
    expect(RunJsonSchema.parse(JSON.parse(jsonRes.stdout)).id).toBe(
      "run-link-rot-1",
    );

    const missingRes = await runToolkit([
      "reports",
      "show",
      "nonexistent-run",
      "--url",
      hub.baseUrl,
    ]);
    expect(missingRes.exitCode).toBe(1);
    expect(missingRes.stderr).toContain("HTTP 404");
  }, 15_000);

  test("lists schedules with HUB_URL env and client-side filters", async () => {
    const res = await runToolkit(["reports", "schedules"], {
      HUB_URL: hub.baseUrl,
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("Reports Schedules: fresh=2/2");
    expect(res.stdout).toContain("link-rot-scan-weekly [fresh]");
    expect(res.stdout).toContain("ops-digest-daily [stale]");

    const filtered = await runToolkit([
      "reports",
      "schedules",
      "--url",
      hub.baseUrl,
      "--freshness",
      "stale",
      "--stream",
      "ops-digest",
      "--json",
    ]);
    expect(filtered.exitCode).toBe(0);
    const parsed = SchedulesJsonSchema.parse(JSON.parse(filtered.stdout));
    expect(parsed.schedules).toHaveLength(1);
    expect(parsed.schedules[0]?.scheduleId).toBe("ops-digest-daily");
  }, 15_000);

  test("lists digests, shows a digest detail, and rejects bad usage", async () => {
    const listRes = await runToolkit([
      "reports",
      "digests",
      "--url",
      hub.baseUrl,
      "--limit",
      "5",
    ]);
    expect(listRes.exitCode).toBe(0);
    expect(hub.getLastUrl()).toBe("/api/v1/reports/feed?tab=digests&limit=5");
    expect(listRes.stdout).toContain("digest-daily-2026-12-30 [ops-digest]");

    const detailRes = await runToolkit([
      "reports",
      "digests",
      "daily",
      "2026-12-30",
      "--body",
      "--url",
      hub.baseUrl,
    ]);
    expect(detailRes.exitCode).toBe(0);
    expect(detailRes.stdout).toContain("Digest daily/2026-12-30 [sent]");
    expect(detailRes.stdout).toContain("Incidents: opened=1  resolved=1");
    expect(detailRes.stdout).toContain("needsMe: [info] Review PR #7899");
    expect(detailRes.stdout).toContain("Plain digest body for 2026-12-30.");

    const jsonRes = await runToolkit([
      "reports",
      "digests",
      "daily",
      "2026-12-30",
      "--json",
      "--url",
      hub.baseUrl,
    ]);
    expect(jsonRes.exitCode).toBe(0);
    expect(DigestJsonSchema.parse(JSON.parse(jsonRes.stdout)).periodKey).toBe(
      "2026-12-30",
    );

    const badSub = await runToolkit(["reports", "unknown"]);
    expect(badSub.exitCode).toBe(1);
    expect(badSub.stderr).toContain("Unknown reports subcommand");

    const badLimit = await runToolkit([
      "reports",
      "list",
      "--url",
      hub.baseUrl,
      "--limit",
      "999",
    ]);
    expect(badLimit.exitCode).toBe(1);
    expect(badLimit.stderr).toContain("--limit must be an integer 1..200");

    const badDigestArgs = await runToolkit([
      "reports",
      "digests",
      "daily",
      "--url",
      hub.baseUrl,
    ]);
    expect(badDigestArgs.exitCode).toBe(1);
    expect(badDigestArgs.stderr).toContain("Usage: toolkit reports digests");
  }, 15_000);
});
