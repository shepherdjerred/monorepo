import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  ProjectSlugSchema,
  parseFindingNumber,
  type ActorInput,
  type SecurityStreamFrame,
} from "#shared/contract.ts";
import { createInMemorySecurityRepository } from "#infrastructure/in-memory-repository.ts";
import { NotFoundError, ValidationError } from "#infrastructure/repository.ts";
import { slugify } from "#domain/keys.ts";
import { createSecurityEventBus } from "#server/event-bus.ts";
import {
  createSecurityFixtureHubServer,
  createSecurityHubServer,
} from "#server/hub-server.ts";
import { createSecurityService } from "#server/service.ts";
import { effectiveActor, viewerFromRequest } from "#server/viewer.ts";

const AGENT: ActorInput = {
  key: "claude-code:sec-test",
  kind: "agent",
  name: "Security Agent",
  metadata: { harness: "claude-code" },
};

const HUMAN: ActorInput = {
  key: "human:jerred",
  kind: "human",
  name: "Jerred",
};

function setup() {
  let tick = 0;
  const base = Date.parse("2026-12-07T12:00:00.000Z");
  const clock = () => new Date(base + tick * 1000);
  const advance = (seconds = 1) => {
    tick += seconds;
  };
  const bus = createSecurityEventBus();
  const events: SecurityStreamFrame[] = [];
  bus.subscribe((frame) => {
    events.push(frame);
  });
  const repository = createInMemorySecurityRepository();
  const service = createSecurityService({
    repository,
    bus,
    clock,
    newId: () => crypto.randomUUID(),
  });
  return { service, bus, events, advance };
}

describe("contract helpers", () => {
  it("parses SEC-N, sec-n, and plain numbers", () => {
    expect(parseFindingNumber("SEC-12")).toBe(12);
    expect(parseFindingNumber("sec-7")).toBe(7);
    expect(parseFindingNumber("42")).toBe(42);
    expect(parseFindingNumber("SEC-0")).toBeNull();
    expect(parseFindingNumber("INC-1")).toBeNull();
  });

  it("rejects reserved project slugs", () => {
    for (const slug of ["findings", "new", "settings", "scans", "learnings"]) {
      expect(ProjectSlugSchema.safeParse(slug).success).toBe(false);
    }
    expect(ProjectSlugSchema.safeParse("monorepo").success).toBe(true);
    expect(ProjectSlugSchema.safeParse("Bad_Slug").success).toBe(false);
  });
});

describe("SecurityService end-to-end", () => {
  it("manages projects, submodules, batch points with auto-submodules, connections, and staleness", async () => {
    const { service, events, advance } = setup();

    const project = await service.upsertProject({
      actor: HUMAN,
      slug: "monorepo",
      name: "Monorepo",
      repoUrl: "https://github.com/shepherdjerred/monorepo",
      defaultBranch: "main",
      description: "Main repo",
    });
    expect(project.slug).toBe("monorepo");
    expect(project.pointCount).toBe(0);

    advance();
    const upsertedPoints = await service.upsertPoints({
      actor: AGENT,
      projectSlug: "monorepo",
      points: [
        {
          submoduleSlug: "scout-api",
          submoduleName: "Scout API",
          lane: "entry_point",
          title: "Discord webhook ingress",
          filePath: "./packages/scout/src/webhook.ts",
          symbol: "handleWebhook",
          lineStart: 12,
          status: "verified",
          verifiedCommit: "abcdef12",
        },
        {
          submoduleSlug: "scout-api",
          lane: "sink",
          title: "Match write query",
          filePath: "packages/scout/src/db.ts",
          symbol: "insertMatch",
          status: "unverified",
        },
      ],
    });
    expect(upsertedPoints).toHaveLength(2);
    expect(upsertedPoints[0]?.key).toBe(
      "entry_point:packages/scout/src/webhook.ts#handleWebhook",
    );
    expect(upsertedPoints[0]?.verifiedBy?.key).toBe(AGENT.key);

    // Submodule was auto-created
    const submodules = await service.listSubmodules("monorepo");
    expect(submodules).toHaveLength(1);
    expect(submodules[0]?.name).toBe("Scout API");

    // Idempotent re-upsert updates in place without duplicating
    advance();
    const reupserted = await service.upsertPoints({
      actor: AGENT,
      projectSlug: "monorepo",
      points: [
        {
          submoduleSlug: "scout-api",
          lane: "entry_point",
          title: "Discord webhook ingress (updated)",
          filePath: "packages/scout/src/webhook.ts",
          symbol: "handleWebhook",
        },
      ],
    });
    expect(reupserted[0]?.id).toBe(upsertedPoints[0]?.id);
    expect(reupserted[0]?.status).toBe("verified");

    const fromId = upsertedPoints[0]?.id ?? "";
    const toId = upsertedPoints[1]?.id ?? "";

    // Self-connection fails validation
    await expect(
      service.connectPoints({
        actor: AGENT,
        projectSlug: "monorepo",
        fromPointId: fromId,
        toPointId: fromId,
        relation: "flows_to",
        note: "",
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    const conn = await service.connectPoints({
      actor: AGENT,
      projectSlug: "monorepo",
      fromPointId: fromId,
      toPointId: toId,
      relation: "flows_to",
      note: "Webhook payload persists match",
    });
    expect(conn.fromPointKey).toBe(upsertedPoints[0]?.key);

    const pointDetail = await service.getPoint(fromId);
    expect(pointDetail.outgoing).toHaveLength(1);
    expect(pointDetail.incoming).toHaveLength(0);

    // Mark stale by changed file path (only verified point matches)
    advance();
    const staleResult = await service.markPointsStale({
      actor: AGENT,
      projectSlug: "monorepo",
      changedFiles: [
        "./packages/scout/src/webhook.ts",
        "packages/scout/src/db.ts",
      ],
      reason: "PR #5500 touched webhook handler",
    });
    expect(staleResult).toEqual({
      updatedCount: 1,
      pointIds: [fromId],
    });
    const staleDetail = await service.getPoint(fromId);
    expect(staleDetail.status).toBe("stale");
    expect(staleDetail.notes).toContain("PR #5500 touched webhook handler");

    await service.disconnectPoints({ actor: AGENT, id: conn.id });
    const afterDisconnect = await service.getPoint(fromId);
    expect(afterDisconnect.outgoing).toHaveLength(0);

    expect(events.map((event) => `${event.entity}:${event.action}`)).toEqual([
      "project:upserted",
      "point:upserted",
      "point:upserted",
      "connection:upserted",
      "point:stale",
      "connection:deleted",
    ]);
  });
});

describe("SecurityService findings, scans, learnings, and surface map", () => {
  it("handles findings with SEC-N refs, fingerprints, focusMode, scans, learnings, and surface map", async () => {
    const { service, advance } = setup();
    await service.upsertProject({
      actor: HUMAN,
      slug: "monorepo",
      name: "Monorepo",
    });
    const [point] = await service.upsertPoints({
      actor: AGENT,
      projectSlug: "monorepo",
      points: [
        {
          submoduleSlug: "hub",
          lane: "entry_point",
          title: "Hub API route",
          filePath: "packages/alert-dashboard/src/server/index.ts",
          status: "verified",
        },
      ],
    });
    if (point === undefined) throw new Error("expected point");

    const scan = await service.logScan({
      actor: AGENT,
      projectSlug: "monorepo",
      kind: "pr-review",
      title: "PR #101 review",
      commit: "11223344",
      prNumber: 101,
      scope: "packages/alert-dashboard",
      summary: "Checked routes",
    });

    const f1 = await service.upsertFinding({
      actor: AGENT,
      projectSlug: "monorepo",
      submoduleSlug: "hub",
      scanId: scan.id,
      fingerprint: "hub:xss-1",
      title: "Unsanitized HTML",
      severity: "high",
      category: "xss",
      cwe: "CWE-79",
      reproduction: "1. Inject script",
      reproductionStatus: "ready",
      pointIds: [point.id],
    });
    expect(f1.identifier).toBe("SEC-1");
    expect(f1.points).toHaveLength(1);

    // Fingerprint re-upsert updates SEC-1 in place
    advance();
    const f1Again = await service.upsertFinding({
      actor: HUMAN,
      projectSlug: "monorepo",
      submoduleSlug: "hub",
      fingerprint: "hub:xss-1",
      title: "Unsanitized HTML in detail view",
      severity: "critical",
      category: "xss",
    });
    expect(f1Again.id).toBe(f1.id);
    expect(f1Again.identifier).toBe("SEC-1");
    expect(f1Again.severity).toBe("critical");

    const f2 = await service.upsertFinding({
      actor: AGENT,
      projectSlug: "monorepo",
      submoduleSlug: "hub",
      title: "Missing nosniff header",
      severity: "low",
      category: "headers",
    });
    expect(f2.identifier).toBe("SEC-2");

    // Lookup by SEC-1, numeric string, and UUID
    const byIdentifier = await service.getFinding("SEC-1");
    const byNumber = await service.getFinding("1");
    const byUuid = await service.getFinding(f1.id);
    expect(byIdentifier.id).toBe(f1.id);
    expect(byNumber.id).toBe(f1.id);
    expect(byUuid.identifier).toBe("SEC-1");

    // Project-agnostic ref resolution (SEC-N, sec-n, numeric, UUID)
    const resolvedById = await service.resolveFindingRef("sec-1");
    expect(resolvedById).toEqual({
      findingId: f1.id,
      identifier: "SEC-1",
      projectSlug: "monorepo",
      path: "/security/monorepo/findings/SEC-1",
    });
    const resolvedByUuid = await service.resolveFindingRef(f1.id);
    expect(resolvedByUuid.identifier).toBe("SEC-1");
    await expect(service.resolveFindingRef("SEC-999")).rejects.toThrow(
      /not found/iu,
    );

    // focusMode returns only open/in_progress critical/high
    const focused = await service.listFindings({
      projectSlug: "monorepo",
      focusMode: true,
      limit: 50,
    });
    expect(focused.map((item) => item.identifier)).toEqual(["SEC-1"]);

    // Attack surface map reflects critical finding tile tone
    const map = await service.attackSurfaceMap("monorepo");
    expect(map.kpis.highCriticalFindings).toBe(1);
    expect(map.submodules[0]?.lanes.entry_point.tiles[0]?.tileTone).toBe(
      "high_critical",
    );

    // Update finding status -> fixed clears point tile tone back to verified
    await service.updateFinding({
      actor: HUMAN,
      ref: "SEC-1",
      status: "fixed",
    });
    const mapAfter = await service.attackSurfaceMap("monorepo");
    expect(mapAfter.kpis.openFindings).toBe(1);
    expect(mapAfter.submodules[0]?.lanes.entry_point.tiles[0]?.tileTone).toBe(
      "verified",
    );

    // Learnings create, update, filter, delete
    const learning = await service.upsertLearning({
      actor: HUMAN,
      projectSlug: "monorepo",
      submoduleSlug: "hub",
      title: "Always sanitize links",
      body: "Use allowlisted URL schemes.",
      tags: ["xss", "hub"],
    });
    const updatedLearning = await service.upsertLearning({
      actor: HUMAN,
      id: learning.id,
      projectSlug: "monorepo",
      title: "Always sanitize markdown links",
      body: "Only allow http, https, mailto.",
      tags: ["xss"],
    });
    expect(updatedLearning.id).toBe(learning.id);
    expect(
      await service.listLearnings({
        projectSlug: "monorepo",
        tag: "xss",
        limit: 50,
      }),
    ).toHaveLength(1);

    await service.deleteLearning({ actor: HUMAN, id: learning.id });
    await service.deleteFinding({ actor: HUMAN, ref: "SEC-2" });
    await expect(service.getFinding("SEC-2")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("viewer attribution, SSE routes, and fixture server", () => {
  it("resolves Tailscale headers for human actors only", () => {
    const req = new Request("http://hub/api/security/trpc/upsertProject", {
      headers: {
        "tailscale-user-login": "jerred@example.com",
        "tailscale-user-name": "Jerred Shepherd",
      },
    });
    const viewer = viewerFromRequest(req);
    expect(viewer).toEqual({
      key: "human:jerred@example.com",
      kind: "human",
      name: "Jerred Shepherd",
    });
    expect(effectiveActor(HUMAN, viewer)).toEqual(viewer);
    expect(effectiveActor(AGENT, viewer)).toEqual(AGENT);
  });

  it("validates SSE project filter on /events/stream", async () => {
    const server = createSecurityHubServer({
      repository: createInMemorySecurityRepository(),
    });
    const app = new Hono();
    server.register(app);
    const bad = await app.request("/events/stream?project=findings");
    expect(bad.status).toBe(400);
  });

  it("seeds rich fixture data for monorepo and dotfiles", async () => {
    const fixture = await createSecurityFixtureHubServer();
    const projects = await fixture.service.listProjects();
    expect(projects.map((p) => p.slug).sort()).toEqual([
      "dotfiles",
      "monorepo",
    ]);

    const map = await fixture.service.attackSurfaceMap("monorepo");
    expect(map.submodules).toHaveLength(10);
    expect(map.kpis.totalPoints).toBe(120);
    expect(map.kpis.openFindings).toBeGreaterThanOrEqual(8);

    const scans = await fixture.service.listScans({
      projectSlug: "monorepo",
      limit: 50,
    });
    expect(scans).toHaveLength(4);

    const learnings = await fixture.service.listLearnings({
      projectSlug: "monorepo",
      limit: 50,
    });
    expect(learnings).toHaveLength(6);

    const pagedLearnings = await fixture.service.listLearnings({
      projectSlug: "monorepo",
      limit: 2,
      offset: 2,
    });
    expect(pagedLearnings.map((l) => l.id)).toEqual(
      learnings.slice(2, 4).map((l) => l.id),
    );

    await expect(
      fixture.service.listFindings({
        submoduleSlug: "hub",
        limit: 50,
      }),
    ).rejects.toThrow(ValidationError);

    const boundarySlug = slugify(`${"a".repeat(99)} bbbb`);
    expect(boundarySlug.endsWith("-")).toBe(false);
    expect(ProjectSlugSchema.safeParse(boundarySlug).success).toBe(true);

    expect(await fixture.ready()).toBe(true);
    await fixture.close();
  });
});
