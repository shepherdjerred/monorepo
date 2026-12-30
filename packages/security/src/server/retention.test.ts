import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { ActorInput, SecurityStreamFrame } from "#shared/contract.ts";
import {
  RunRetentionInputSchema,
  RunRetentionResultSchema,
} from "#shared/retention-contract.ts";
import { createInMemorySecurityRepository } from "#infrastructure/in-memory-repository.ts";
import { createSecurityEventBus } from "#server/event-bus.ts";
import { createSecurityHubServer } from "#server/hub-server.ts";
import { createSecurityService } from "#server/service.ts";
import {
  TAILSCALE_LOGIN_HEADER,
  TAILSCALE_NAME_HEADER,
} from "#server/viewer.ts";

const MS_PER_DAY = 86_400_000;

const RUNNER: ActorInput = {
  key: "runner:retention-test",
  kind: "runner",
  name: "Retention Runner",
};

function setup(initialIso = "2026-01-01T00:00:00.000Z") {
  let currentMs = Date.parse(initialIso);
  const clock = () => new Date(currentMs);
  const advanceDays = (days: number) => {
    currentMs += days * MS_PER_DAY;
  };
  const advanceMs = (ms: number) => {
    currentMs += ms;
  };
  const repository = createInMemorySecurityRepository();
  const bus = createSecurityEventBus();
  const events: SecurityStreamFrame[] = [];
  bus.subscribe((frame) => {
    events.push(frame);
  });
  const service = createSecurityService({
    repository,
    bus,
    clock,
    newId: () => crypto.randomUUID(),
  });
  const server = createSecurityHubServer({ repository, clock });
  const app = new Hono();
  server.register(app);
  const caller = server.trpc.router.createCaller({
    service: server.service,
    viewer: null,
  });
  const logScan = (
    projectSlug: string,
    kind: string,
    title: string,
    finishedAt: string | null = clock().toISOString(),
  ) =>
    service.logScan({
      actor: RUNNER,
      projectSlug,
      kind,
      title,
      scope: "",
      summary: "",
      startedAt: clock().toISOString(),
      finishedAt,
    });
  return {
    service,
    server,
    app,
    caller,
    events,
    clock,
    advanceDays,
    advanceMs,
    logScan,
  };
}

describe("retention input validation", () => {
  it("defaults dryRun to true, retentionDays to 90, batchSize to 100, and excludeIds to []", () => {
    const parsed = RunRetentionInputSchema.parse({ actor: RUNNER });
    expect(parsed.dryRun).toBe(true);
    expect(parsed.retentionDays).toBe(90);
    expect(parsed.batchSize).toBe(100);
    expect(parsed.excludeIds).toEqual([]);
  });

  it("rejects out-of-range batchSize, retentionDays, invalid UUIDs, and unknown keys", () => {
    expect(
      RunRetentionInputSchema.safeParse({ actor: RUNNER, batchSize: 0 })
        .success,
    ).toBe(false);
    expect(
      RunRetentionInputSchema.safeParse({ actor: RUNNER, batchSize: 501 })
        .success,
    ).toBe(false);
    expect(
      RunRetentionInputSchema.safeParse({ actor: RUNNER, retentionDays: 0 })
        .success,
    ).toBe(false);
    expect(
      RunRetentionInputSchema.safeParse({
        actor: RUNNER,
        excludeIds: ["not-a-uuid"],
      }).success,
    ).toBe(false);
    expect(
      RunRetentionInputSchema.safeParse({
        actor: RUNNER,
        unexpectedFlag: true,
      }).success,
    ).toBe(false);
  });
});

async function seedProtectedAndEligibleDataset(ctx: ReturnType<typeof setup>) {
  const { service, advanceDays, advanceMs, logScan } = ctx;
  await service.upsertProject({
    actor: RUNNER,
    slug: "monorepo",
    name: "Monorepo",
  });
  const points = await service.upsertPoints({
    actor: RUNNER,
    projectSlug: "monorepo",
    points: [
      {
        submoduleSlug: "api",
        lane: "entry_point",
        title: "HTTP ingress",
        filePath: "src/api.ts",
        status: "verified",
      },
      {
        submoduleSlug: "api",
        lane: "sink",
        title: "DB query",
        filePath: "src/db.ts",
        status: "verified",
      },
    ],
  });
  const [p1, p2] = points;
  if (p1 === undefined || p2 === undefined) {
    throw new Error("Expected two points");
  }
  await service.connectPoints({
    actor: RUNNER,
    projectSlug: "monorepo",
    fromPointId: p1.id,
    toPointId: p2.id,
    relation: "flows_to",
    note: "keep",
  });
  await service.upsertLearning({
    actor: RUNNER,
    projectSlug: "monorepo",
    title: "Keep learning",
    body: "Durable security knowledge",
  });

  const oldPrScanEligible = await logScan("monorepo", "pr", "Old PR scan #1");
  advanceMs(1000);
  const oldPrScanWithOpenFinding = await logScan(
    "monorepo",
    "pr",
    "Old PR scan #2 (linked to open finding)",
  );
  advanceMs(1000);
  const oldPrScanLatestBaseline = await logScan(
    "monorepo",
    "pr",
    "Latest PR scan (active baseline)",
  );
  advanceMs(1000);
  const oldFullScanLatestBaseline = await logScan(
    "monorepo",
    "full",
    "Latest full scan (active baseline)",
  );
  advanceMs(1000);
  const unfinishedCustomOlder = await logScan(
    "monorepo",
    "custom",
    "Old unfinished custom scan",
    null,
  );
  advanceMs(1000);
  const latestCustomCompleted = await logScan(
    "monorepo",
    "custom",
    "Latest custom completed scan",
  );

  const fixedUnlinked = await service.upsertFinding({
    actor: RUNNER,
    projectSlug: "monorepo",
    scanId: oldPrScanEligible.id,
    title: "Old fixed unlinked",
    severity: "low",
    category: "test",
    status: "fixed",
    pointIds: [p1.id],
  });
  const falsePositiveUnlinked = await service.upsertFinding({
    actor: RUNNER,
    projectSlug: "monorepo",
    title: "Old false positive unlinked",
    severity: "info",
    category: "test",
    status: "false_positive",
  });
  const openFinding = await service.upsertFinding({
    actor: RUNNER,
    projectSlug: "monorepo",
    scanId: oldPrScanWithOpenFinding.id,
    title: "Old open finding",
    severity: "high",
    category: "auth",
    status: "open",
  });
  const inProgressFinding = await service.upsertFinding({
    actor: RUNNER,
    projectSlug: "monorepo",
    title: "Old in-progress finding",
    severity: "medium",
    category: "auth",
    status: "in_progress",
  });
  const acceptedRiskFinding = await service.upsertFinding({
    actor: RUNNER,
    projectSlug: "monorepo",
    title: "Old accepted risk",
    severity: "low",
    category: "config",
    status: "accepted_risk",
  });
  const trackerLinkedFixed = await service.upsertFinding({
    actor: RUNNER,
    projectSlug: "monorepo",
    title: "Old fixed but Tracker-linked",
    severity: "high",
    category: "auth",
    status: "fixed",
    trackerIssueKey: "AI-1234",
  });

  advanceDays(120);
  const recentFixed = await service.upsertFinding({
    actor: RUNNER,
    projectSlug: "monorepo",
    title: "Recent fixed unlinked",
    severity: "low",
    category: "test",
    status: "fixed",
  });

  return {
    p1,
    oldPrScanEligible,
    oldPrScanWithOpenFinding,
    oldPrScanLatestBaseline,
    oldFullScanLatestBaseline,
    unfinishedCustomOlder,
    latestCustomCompleted,
    fixedUnlinked,
    falsePositiveUnlinked,
    openFinding,
    inProgressFinding,
    acceptedRiskFinding,
    trackerLinkedFixed,
    recentFixed,
  };
}

describe("retention safety and protection invariants", () => {
  it("defaults to dry-run and protects open, accepted_risk, linked, unfinished, latest-baseline, and structural records", async () => {
    const ctx = setup();
    const { service, events } = ctx;
    const seeded = await seedProtectedAndEligibleDataset(ctx);
    events.length = 0;

    // 1. Dry-run (default)
    const dryResult = await service.runRetention(
      RunRetentionInputSchema.parse({ actor: RUNNER }),
    );
    expect(dryResult.dryRun).toBe(true);
    expect(dryResult.scans.eligibleCount).toBe(1);
    expect(dryResult.scans.deletedCount).toBe(0);
    expect(dryResult.scans.sampleIds).toEqual([seeded.oldPrScanEligible.id]);
    expect(dryResult.findings.eligibleCount).toBe(2);
    expect(dryResult.findings.deletedCount).toBe(0);
    expect(new Set(dryResult.findings.sampleIds)).toEqual(
      new Set([seeded.fixedUnlinked.id, seeded.falsePositiveUnlinked.id]),
    );
    expect(dryResult.hasMore).toBe(false);
    expect(events).toHaveLength(0);

    // 2. Explicit delete with per-call excludeIds
    const excludedRun = await service.runRetention(
      RunRetentionInputSchema.parse({
        actor: RUNNER,
        dryRun: false,
        excludeIds: [seeded.oldPrScanEligible.id, seeded.fixedUnlinked.id],
      }),
    );
    expect(excludedRun.scans.deletedCount).toBe(0);
    expect(excludedRun.findings.deletedCount).toBe(1);
    expect(excludedRun.findings.sampleIds).toEqual([
      seeded.falsePositiveUnlinked.id,
    ]);

    // 3. Subsequent call without excludeIds proves exclusions are per-call only
    const secondRun = await service.runRetention(
      RunRetentionInputSchema.parse({ actor: RUNNER, dryRun: false }),
    );
    expect(secondRun.scans.deletedCount).toBe(1);
    expect(secondRun.scans.sampleIds).toEqual([seeded.oldPrScanEligible.id]);
    expect(secondRun.findings.deletedCount).toBe(1);
    expect(secondRun.findings.sampleIds).toEqual([seeded.fixedUnlinked.id]);
    expect(
      events.some((e) => e.entity === "scan" && e.action === "deleted"),
    ).toBe(true);
    expect(
      events.some((e) => e.entity === "finding" && e.action === "deleted"),
    ).toBe(true);

    // 4. Verify all protected records still exist
    const remainingScans = await service.listScans({
      projectSlug: "monorepo",
      limit: 50,
    });
    expect(new Set(remainingScans.map((s) => s.id))).toEqual(
      new Set([
        seeded.oldPrScanWithOpenFinding.id,
        seeded.oldPrScanLatestBaseline.id,
        seeded.oldFullScanLatestBaseline.id,
        seeded.unfinishedCustomOlder.id,
        seeded.latestCustomCompleted.id,
      ]),
    );

    const remainingFindings = await service.listFindings({
      projectSlug: "monorepo",
      limit: 50,
    });
    expect(new Set(remainingFindings.map((f) => f.id))).toEqual(
      new Set([
        seeded.openFinding.id,
        seeded.inProgressFinding.id,
        seeded.acceptedRiskFinding.id,
        seeded.trackerLinkedFixed.id,
        seeded.recentFixed.id,
      ]),
    );

    expect(await service.listProjects()).toHaveLength(1);
    expect(await service.listSubmodules("monorepo")).toHaveLength(1);
    expect(
      await service.listPoints({ projectSlug: "monorepo", limit: 50 }),
    ).toHaveLength(2);
    const pointDetail = await service.getPoint(seeded.p1.id);
    expect(pointDetail.outgoing).toHaveLength(1);
    expect(
      await service.listLearnings({ projectSlug: "monorepo", limit: 50 }),
    ).toHaveLength(1);
  });

  it("scopes retention to a single project when projectSlug is specified", async () => {
    const { service, advanceDays, advanceMs, logScan } = setup();
    await service.upsertProject({
      actor: RUNNER,
      slug: "alpha",
      name: "Alpha",
    });
    await service.upsertProject({ actor: RUNNER, slug: "beta", name: "Beta" });

    for (const slug of ["alpha", "beta"]) {
      await logScan(slug, "pr", `${slug} old`);
      advanceMs(1000);
      await logScan(slug, "pr", `${slug} latest`);
    }

    advanceDays(100);
    const result = await service.runRetention(
      RunRetentionInputSchema.parse({
        actor: RUNNER,
        projectSlug: "alpha",
        dryRun: false,
      }),
    );
    expect(result.projectSlug).toBe("alpha");
    expect(result.scans.deletedCount).toBe(1);
    expect(
      await service.listScans({ projectSlug: "alpha", limit: 10 }),
    ).toHaveLength(1);
    expect(
      await service.listScans({ projectSlug: "beta", limit: 10 }),
    ).toHaveLength(2);
  });
});

describe("bounded batching, sampleIds cap, and HTTP/tRPC routes", () => {
  it("drains batches bounded by batchSize with accurate hasMore and caps sampleIds at 20", async () => {
    const { service, advanceDays, advanceMs, logScan } = setup();
    await service.upsertProject({
      actor: RUNNER,
      slug: "monorepo",
      name: "Monorepo",
    });

    // Create 25 eligible old scans + 1 latest baseline, and 25 eligible old findings
    for (let i = 0; i < 26; i += 1) {
      await logScan("monorepo", "pr", `Scan ${String(i)}`);
      advanceMs(1000);
    }
    for (let i = 0; i < 25; i += 1) {
      await service.upsertFinding({
        actor: RUNNER,
        projectSlug: "monorepo",
        title: `Fixed ${String(i)}`,
        severity: "low",
        category: "test",
        status: "fixed",
      });
      advanceMs(1000);
    }

    advanceDays(120);

    // Dry-run with batchSize 30 verifies sampleIds cap of 20
    const preview = await service.runRetention(
      RunRetentionInputSchema.parse({
        actor: RUNNER,
        batchSize: 30,
      }),
    );
    expect(preview.scans.eligibleCount).toBe(25);
    expect(preview.scans.sampleIds).toHaveLength(20);
    expect(preview.findings.eligibleCount).toBe(25);
    expect(preview.findings.sampleIds).toHaveLength(20);
    expect(preview.hasMore).toBe(false);

    // Drain in batches of 10
    const deletedScans: number[] = [];
    const deletedFindings: number[] = [];
    let hasMore = true;
    while (hasMore) {
      const step = await service.runRetention(
        RunRetentionInputSchema.parse({
          actor: RUNNER,
          batchSize: 10,
          dryRun: false,
        }),
      );
      deletedScans.push(step.scans.deletedCount);
      deletedFindings.push(step.findings.deletedCount);
      hasMore = step.hasMore;
    }

    expect(deletedScans).toEqual([10, 10, 5]);
    expect(deletedFindings).toEqual([10, 10, 5]);
    expect(
      await service.listScans({ projectSlug: "monorepo", limit: 50 }),
    ).toHaveLength(1);
    expect(
      await service.listFindings({ projectSlug: "monorepo", limit: 50 }),
    ).toHaveLength(0);
  });

  it("enforces auth, validation, and error codes on POST /admin/retention and tRPC runRetention", async () => {
    const { app, caller, server, advanceDays, advanceMs, logScan } = setup();
    await server.service.upsertProject({
      actor: RUNNER,
      slug: "monorepo",
      name: "Monorepo",
    });
    await logScan("monorepo", "pr", "Old scan");
    advanceMs(1000);
    await logScan("monorepo", "pr", "Latest scan");
    advanceDays(120);

    // 401 without actor or Tailscale header
    const unauth = await app.request("/admin/retention", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(unauth.status).toBe(401);

    // 400 on invalid JSON
    const badJson = await app.request("/admin/retention", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(badJson.status).toBe(400);

    // 400 on invalid batchSize
    const badBatch = await app.request("/admin/retention", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [TAILSCALE_LOGIN_HEADER]: "jerred@sjer.red",
      },
      body: JSON.stringify({ batchSize: 999 }),
    });
    expect(badBatch.status).toBe(400);

    // 404 on unknown projectSlug
    const missingProject = await app.request("/admin/retention", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [TAILSCALE_LOGIN_HEADER]: "jerred@sjer.red",
      },
      body: JSON.stringify({ projectSlug: "does-not-exist" }),
    });
    expect(missingProject.status).toBe(404);

    // 200 with Tailscale viewer header (defaults to dryRun: true)
    const tailscaleDryRun = await app.request("/admin/retention", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [TAILSCALE_LOGIN_HEADER]: "jerred@sjer.red",
        [TAILSCALE_NAME_HEADER]: "Jerred",
      },
      body: JSON.stringify({}),
    });
    expect(tailscaleDryRun.status).toBe(200);
    const body = RunRetentionResultSchema.parse(await tailscaleDryRun.json());
    expect(body.dryRun).toBe(true);
    expect(body.scans.eligibleCount).toBe(1);
    expect(body.scans.deletedCount).toBe(0);

    // tRPC mutation works and deletes when dryRun: false
    const trpcResult = await caller.runRetention({
      actor: RUNNER,
      dryRun: false,
    });
    expect(trpcResult.dryRun).toBe(false);
    expect(trpcResult.scans.deletedCount).toBe(1);
  });
});
