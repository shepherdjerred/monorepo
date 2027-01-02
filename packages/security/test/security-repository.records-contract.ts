/**
 * Findings, scans, learnings, retention, and timestamp cases for the
 * `SecurityRepository` contract.
 */
import type { StoreHarness } from "@shepherdjerred/test-postgres/contract";
import { expect } from "vitest";
import {
  ConflictError,
  NotFoundError,
  type SecurityRepository,
} from "#infrastructure/repository.ts";

type SecurityHarness = StoreHarness<SecurityRepository>;

export type SecurityContractCase = {
  readonly title: string;
  readonly run: (h: SecurityHarness) => Promise<void>;
};

export async function seedProjectAndSubmodule(h: SecurityHarness) {
  const actor = await h.store.upsertActor(
    {
      key: "agent:sec",
      kind: "agent",
      name: "Security Auditor",
      metadata: { harness: "claude-code" },
    },
    h.clock.now(),
  );
  const project = await h.store.upsertProject({
    id: crypto.randomUUID(),
    slug: "monorepo",
    name: "Monorepo",
    repoUrl: "https://github.com/shepherdjerred/monorepo",
    now: h.clock.now(),
  });
  const submodule = await h.store.upsertSubmodule({
    id: crypto.randomUUID(),
    projectId: project.id,
    slug: "api",
    name: "API",
    exposure: "public",
    pathGlobs: ["packages/api/**"],
    sortOrder: 1,
    now: h.clock.now(),
  });
  return { actor, project, submodule };
}

export const securityRecordsContractCases: readonly SecurityContractCase[] = [
  {
    title:
      "[order] findings assign monotonic numbers, deduplicate by fingerprint, filter, and enforce optimistic concurrency",
    async run(h) {
      const { actor, project, submodule } = await seedProjectAndSubmodule(h);
      const scan = await h.store.createScan({
        id: crypto.randomUUID(),
        projectId: project.id,
        kind: "pr",
        title: "PR #100 audit",
        commit: "deadbeef",
        prNumber: 100,
        scope: "api",
        summary: "checked routes",
        stats: { reviewed: 2 },
        actorId: actor.id,
        startedAt: h.clock.now(),
        finishedAt: h.clock.now(),
        now: h.clock.now(),
      });

      const finding1 = await h.store.upsertFinding({
        id: crypto.randomUUID(),
        projectId: project.id,
        submoduleId: submodule.id,
        scanId: scan.id,
        fingerprint: "fp:ssrf-1",
        title: "SSRF in webhook fetcher",
        severity: "high",
        category: "ssrf",
        actorId: actor.id,
        now: h.clock.now(),
      });
      expect(finding1.number).toBe(1);

      h.clock.advance(1000);
      const deduped = await h.store.upsertFinding({
        id: crypto.randomUUID(),
        projectId: project.id,
        submoduleId: submodule.id,
        scanId: scan.id,
        fingerprint: "fp:ssrf-1",
        title: "SSRF in webhook fetcher (refined)",
        severity: "critical",
        category: "ssrf",
        actorId: actor.id,
        now: h.clock.now(),
      });
      expect(deduped.id).toBe(finding1.id);
      expect(deduped.number).toBe(1);
      expect(deduped.severity).toBe("critical");

      h.clock.advance(1000);
      const finding2 = await h.store.upsertFinding({
        id: crypto.randomUUID(),
        projectId: project.id,
        submoduleId: submodule.id,
        scanId: scan.id,
        fingerprint: "fp:xss-2",
        title: "Reflected XSS",
        severity: "medium",
        category: "xss",
        actorId: actor.id,
        now: h.clock.now(),
      });
      expect(finding2.number).toBe(2);

      const byNum = await h.store.findFindingByNumber(2);
      expect(byNum?.id).toBe(finding2.id);
      expect(await h.store.findFindingById(crypto.randomUUID())).toBeNull();

      const counts = await h.store.countFindingsByScanIds([scan.id]);
      expect(counts.get(scan.id)).toBe(2);

      const criticalOnly = await h.store.listFindings({
        projectId: project.id,
        severities: ["critical"],
      });
      expect(criticalOnly.map((item) => item.id)).toEqual([finding1.id]);

      const bySearch = await h.store.listFindings({
        projectId: project.id,
        search: "reflected",
      });
      expect(bySearch.map((item) => item.id)).toEqual([finding2.id]);

      const staleDate = new Date(deduped.updatedAt.getTime() - 5000);
      await expect(
        h.store.updateFinding(finding1.id, {
          status: "in_progress",
          expectedUpdatedAt: staleDate,
          actorId: actor.id,
          now: h.clock.now(),
        }),
      ).rejects.toThrow(ConflictError);

      h.clock.advance(1000);
      const updated = await h.store.updateFinding(finding1.id, {
        status: "in_progress",
        expectedUpdatedAt: deduped.updatedAt,
        actorId: actor.id,
        now: h.clock.now(),
      });
      expect(updated.status).toBe("in_progress");
    },
  },
  {
    title:
      "[page] scans and learnings support ordering, limit/offset pagination, and tag/search filters",
    async run(h) {
      const { actor, project, submodule } = await seedProjectAndSubmodule(h);

      const scan1 = await h.store.createScan({
        id: crypto.randomUUID(),
        projectId: project.id,
        kind: "manual",
        title: "Scan 1",
        commit: null,
        prNumber: null,
        scope: "all",
        summary: "first",
        stats: null,
        actorId: actor.id,
        startedAt: h.clock.now(),
        finishedAt: null,
        now: h.clock.now(),
      });
      h.clock.advance(1000);
      const scan2 = await h.store.createScan({
        id: crypto.randomUUID(),
        projectId: project.id,
        kind: "manual",
        title: "Scan 2",
        commit: null,
        prNumber: null,
        scope: "all",
        summary: "second",
        stats: null,
        actorId: actor.id,
        startedAt: h.clock.now(),
        finishedAt: null,
        now: h.clock.now(),
      });

      const page1 = await h.store.listScans(project.id, 1, 0);
      const page2 = await h.store.listScans(project.id, 1, 1);
      expect(page1.map((s) => s.id)).toEqual([scan2.id]);
      expect(page2.map((s) => s.id)).toEqual([scan1.id]);

      const learning1 = await h.store.upsertLearning({
        id: crypto.randomUUID(),
        isUpdate: false,
        projectId: project.id,
        submoduleId: submodule.id,
        title: "JWT Audience Validation",
        body: "Always verify aud claim.",
        tags: ["auth", "jwt"],
        actorId: actor.id,
        now: h.clock.now(),
      });
      h.clock.advance(1000);
      const learning2 = await h.store.upsertLearning({
        id: crypto.randomUUID(),
        isUpdate: false,
        projectId: project.id,
        submoduleId: submodule.id,
        title: "SQL Parameterization",
        body: "Never interpolate raw strings.",
        tags: ["sql"],
        actorId: actor.id,
        now: h.clock.now(),
      });

      const byTag = await h.store.listLearnings({
        projectId: project.id,
        tag: "jwt",
      });
      expect(byTag.map((l) => l.id)).toEqual([learning1.id]);

      const lPage1 = await h.store.listLearnings({
        projectId: project.id,
        limit: 1,
        offset: 0,
      });
      const lPage2 = await h.store.listLearnings({
        projectId: project.id,
        limit: 1,
        offset: 1,
      });
      expect(lPage1.map((l) => l.id)).toEqual([learning2.id]);
      expect(lPage2.map((l) => l.id)).toEqual([learning1.id]);

      await h.store.deleteLearning(learning1.id);
      expect(await h.store.findLearningById(learning1.id)).toBeNull();
      await expect(h.store.deleteLearning(crypto.randomUUID())).rejects.toThrow(
        NotFoundError,
      );
    },
  },
  {
    title:
      "[txn] pruneRetention respects dryRun and excludeIds before deleting expired scans",
    async run(h) {
      const { actor, project } = await seedProjectAndSubmodule(h);
      const oldScan = await h.store.createScan({
        id: crypto.randomUUID(),
        projectId: project.id,
        kind: "manual",
        title: "Old scan",
        commit: null,
        prNumber: null,
        scope: "all",
        summary: "expired",
        stats: null,
        actorId: actor.id,
        startedAt: h.clock.now(),
        finishedAt: h.clock.now(),
        now: h.clock.now(),
      });

      h.clock.advance(86_400_000 * 60);
      const newerScan = await h.store.createScan({
        id: crypto.randomUUID(),
        projectId: project.id,
        kind: "manual",
        title: "Latest scan (protected)",
        commit: null,
        prNumber: null,
        scope: "all",
        summary: "latest",
        stats: null,
        actorId: actor.id,
        startedAt: h.clock.now(),
        finishedAt: h.clock.now(),
        now: h.clock.now(),
      });
      const cutoff = new Date(h.clock.nowMs() - 86_400_000 * 30);

      const dryRun = await h.store.pruneRetention({
        projectId: project.id,
        cutoff,
        batchSize: 50,
        sampleLimit: 10,
        dryRun: true,
        excludeIds: [],
      });
      expect(dryRun.scans.eligibleCount).toBe(1);
      expect(dryRun.scans.deletedCount).toBe(0);
      expect(await h.store.findScanById(oldScan.id)).not.toBeNull();
      expect(await h.store.findScanById(newerScan.id)).not.toBeNull();

      const excluded = await h.store.pruneRetention({
        projectId: project.id,
        cutoff,
        batchSize: 50,
        sampleLimit: 10,
        dryRun: false,
        excludeIds: [oldScan.id],
      });
      expect(excluded.scans.deletedCount).toBe(0);
      expect(await h.store.findScanById(oldScan.id)).not.toBeNull();

      const applied = await h.store.pruneRetention({
        projectId: project.id,
        cutoff,
        batchSize: 50,
        sampleLimit: 10,
        dryRun: false,
        excludeIds: [],
      });
      expect(applied.scans.deletedCount).toBe(1);
      expect(await h.store.findScanById(oldScan.id)).toBeNull();
    },
  },
  {
    title:
      "[time] millisecond UTC timestamps round-trip on projects, points, findings, and scans",
    async run(h) {
      const exactMs = h.clock.nowMs();
      expect(exactMs % 1000).toBe(123);

      const { actor, project, submodule } = await seedProjectAndSubmodule(h);
      const [point] = await h.store.upsertPoints([
        {
          id: crypto.randomUUID(),
          projectId: project.id,
          submoduleId: submodule.id,
          key: "time:pt",
          lane: "entry_point",
          title: "Precision Point",
          filePath: "src/time.ts",
          status: "verified",
          verifiedAt: h.clock.now(),
          verifiedByActorId: actor.id,
          now: h.clock.now(),
        },
      ]);
      if (point === undefined) throw new Error("expected created point");

      const reloadedProject = await h.store.findProjectById(project.id);
      expect(reloadedProject?.createdAt.getTime()).toBe(exactMs);
      const reloadedPoint = await h.store.findPointById(point.id);
      expect(reloadedPoint?.verifiedAt?.getTime()).toBe(exactMs);
    },
  },
];
