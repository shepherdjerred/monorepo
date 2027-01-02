/**
 * The `ErrorsRepository` contract, run on the in-memory twin in the `ci` tier
 * (`errors-repository.memory.contract.test.ts`) and on PostgreSQL in the
 * `extended` tier (`errors-repository.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[order]`, `[unique]`, `[txn]`,
 * `[case]`, `[time]`, `[page]`).
 */
import {
  runStoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import {
  errorsAuxContractCases,
  makeContractEvent,
  type ErrorsContractCase,
} from "./errors-repository.aux-contract.ts";
import type { ErrorsRepository } from "#infrastructure/repository-types.ts";
import { CANONICAL_PROJECTS } from "#infrastructure/seed-projects.ts";

type ErrorsHarness = StoreHarness<ErrorsRepository>;

const coreContractCases: readonly ErrorsContractCase[] = [
  {
    title:
      "[unique] seedCanonicalProjects is idempotent and projects round-trip by id and slug",
    async run(h) {
      expect(await h.store.ping()).toBe(true);

      const firstSeed = await h.store.seedCanonicalProjects();
      expect(firstSeed).toBe(CANONICAL_PROJECTS.length);
      expect(await h.store.seedCanonicalProjects()).toBe(0);

      const created = await h.store.createProject({
        name: "Contract Sandbox",
        alertOnNewIssue: true,
        alertOnRegression: true,
        retentionMaxEvents: 50,
      });
      expect(created.slug).toBe("contract-sandbox");

      const byId = await h.store.getProject(created.id);
      const bySlug = await h.store.getProject(created.slug);
      expect(byId?.id).toBe(created.id);
      expect(bySlug?.id).toBe(created.id);
      expect(await h.store.getProject("nonexistent-project")).toBeNull();

      const auth = await h.store.getProjectAuth(created.id);
      expect(auth?.publicKey).toBe(created.publicKey);
      expect(await h.store.getProjectAuth(999_999)).toBeNull();

      const updated = await h.store.updateProject(created.id, {
        name: "Contract Sandbox Renamed",
        alertOnNewIssue: false,
      });
      expect(updated?.name).toBe("Contract Sandbox Renamed");
      expect(updated?.alertOnNewIssue).toBe(false);
      expect(
        await h.store.updateProject("nonexistent-project", { name: "Nope" }),
      ).toBeNull();
    },
  },
  {
    title:
      "[unique] ingestEvent checks auth, deduplicates eventId, groups by fingerprint, and regresses resolved issues",
    async run(h) {
      const project = await h.store.createProject({
        name: "Ingest Service",
        alertOnNewIssue: true,
        alertOnRegression: true,
        retentionMaxEvents: 50,
      });

      const unauthorized = await h.store.ingestEvent({
        projectId: project.id,
        publicKey: "wrong-key",
        normalizedEvent: makeContractEvent({
          eventId: "evt_unauth_1",
          timestamp: h.clock.now(),
        }),
      });
      expect(unauthorized.status).toBe("unauthorized");

      const first = await h.store.ingestEvent({
        projectId: project.id,
        publicKey: project.publicKey,
        normalizedEvent: makeContractEvent({
          eventId: "evt_group_1",
          timestamp: h.clock.now(),
        }),
      });
      if (first.status !== "accepted") throw new Error("expected accepted");
      expect(first.isNewIssue).toBe(true);
      expect(first.regressed).toBe(false);

      const duplicate = await h.store.ingestEvent({
        projectId: project.id,
        publicKey: project.publicKey,
        normalizedEvent: makeContractEvent({
          eventId: "evt_group_1",
          timestamp: h.clock.now(),
        }),
      });
      if (duplicate.status !== "duplicate")
        throw new Error("expected duplicate");
      expect(duplicate.issueId).toBe(first.issueId);

      h.clock.advance(1000);
      const grouped = await h.store.ingestEvent({
        projectId: project.id,
        publicKey: project.publicKey,
        normalizedEvent: makeContractEvent({
          eventId: "evt_group_2",
          timestamp: h.clock.now(),
        }),
      });
      if (grouped.status !== "accepted") throw new Error("expected accepted");
      expect(grouped.issueId).toBe(first.issueId);
      expect(grouped.isNewIssue).toBe(false);

      const resolved = await h.store.updateIssueState(first.issueId, {
        state: "RESOLVED",
      });
      expect(resolved.status).toBe("ok");

      h.clock.advance(1000);
      const regressed = await h.store.ingestEvent({
        projectId: project.id,
        publicKey: project.publicKey,
        normalizedEvent: makeContractEvent({
          eventId: "evt_group_3",
          timestamp: h.clock.now(),
        }),
      });
      if (regressed.status !== "accepted") throw new Error("expected accepted");
      expect(regressed.issueId).toBe(first.issueId);
      expect(regressed.regressed).toBe(true);
    },
  },
  {
    title:
      "[case] listIssues filters by project, state, release, and case-insensitive search",
    async run(h) {
      const project = await h.store.createProject({
        name: "Filter Service",
        alertOnNewIssue: false,
        alertOnRegression: false,
        retentionMaxEvents: 50,
      });

      const first = await h.store.ingestEvent({
        projectId: project.id,
        publicKey: project.publicKey,
        normalizedEvent: makeContractEvent({
          eventId: "evt_f_1",
          timestamp: h.clock.now(),
          type: "DatabaseError",
          value: "Connection Pool Exhausted",
          level: "error",
          release: "1.0.0",
        }),
      });
      h.clock.advance(1000);
      const second = await h.store.ingestEvent({
        projectId: project.id,
        publicKey: project.publicKey,
        normalizedEvent: makeContractEvent({
          eventId: "evt_f_2",
          timestamp: h.clock.now(),
          type: "ValidationWarning",
          value: "Deprecated header received",
          level: "warning",
          release: "2.0.0",
        }),
      });
      if (first.status !== "accepted" || second.status !== "accepted") {
        throw new Error("expected accepted");
      }

      const bySearch = await h.store.listIssues({
        project: project.slug,
        q: "pool exhausted",
        sort: "last_seen",
        order: "desc",
        limit: 20,
      });
      expect(bySearch.items.map((item) => item.id)).toEqual([first.issueId]);

      const byRelease = await h.store.listIssues({
        project: project.slug,
        release: "2.0.0",
        sort: "last_seen",
        order: "desc",
        limit: 20,
      });
      expect(byRelease.items.map((item) => item.id)).toEqual([second.issueId]);

      await h.store.updateIssueState(second.issueId, { state: "MUTED" });
      const muted = await h.store.listIssues({
        project: project.slug,
        state: "MUTED",
        sort: "last_seen",
        order: "desc",
        limit: 20,
      });
      expect(muted.items.map((item) => item.id)).toEqual([second.issueId]);
    },
  },
  {
    title:
      "[txn] updateIssueState enforces expectedRevision, bulkUpdateIssues updates in batch, and setTrackerIssue links",
    async run(h) {
      const project = await h.store.createProject({
        name: "State Service",
        alertOnNewIssue: false,
        alertOnRegression: false,
        retentionMaxEvents: 50,
      });

      const ingested = await h.store.ingestEvent({
        projectId: project.id,
        publicKey: project.publicKey,
        normalizedEvent: makeContractEvent({
          eventId: "evt_state_1",
          timestamp: h.clock.now(),
        }),
      });
      if (ingested.status !== "accepted") throw new Error("expected accepted");

      expect(
        await h.store.updateIssueState(crypto.randomUUID(), {
          state: "RESOLVED",
        }),
      ).toEqual({ status: "not_found" });

      const conflict = await h.store.updateIssueState(ingested.issueId, {
        state: "RESOLVED",
        expectedRevision: 99,
      });
      expect(conflict.status).toBe("conflict");

      const ok = await h.store.updateIssueState(ingested.issueId, {
        state: "RESOLVED",
        expectedRevision: 1,
      });
      expect(ok.status).toBe("ok");

      const linked = await h.store.setTrackerIssue(ingested.issueId, "AI-1721");
      expect(linked?.trackerIssueIdentifier).toBe("AI-1721");

      const bulk = await h.store.bulkUpdateIssues({
        ids: [ingested.issueId, crypto.randomUUID()],
        state: "MUTED",
      });
      expect(bulk.updatedCount).toBe(1);
      expect(bulk.items.map((item) => item.id)).toEqual([ingested.issueId]);
    },
  },
];

const allCases: readonly ErrorsContractCase[] = [
  ...coreContractCases,
  ...errorsAuxContractCases,
];

export function describeErrorsRepositoryContract(
  label: string,
  make: () => Promise<ErrorsHarness>,
): void {
  describe(`ErrorsRepository contract (${label})`, () => {
    for (const testCase of allCases) {
      it(testCase.title, () => runStoreContractCase(make, testCase.run));
    }
  });
}
