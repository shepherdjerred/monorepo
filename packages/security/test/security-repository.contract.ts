/**
 * The `SecurityRepository` contract, run on the in-memory twin in the `ci`
 * tier (`security-repository.memory.contract.test.ts`) and on PostgreSQL in
 * the `extended` tier
 * (`security-repository.postgres.contract.integration.test.ts`).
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
  NotFoundError,
  type SecurityRepository,
} from "#infrastructure/repository.ts";
import {
  securityRecordsContractCases,
  seedProjectAndSubmodule,
  type SecurityContractCase,
} from "./security-repository.records-contract.ts";

type SecurityHarness = StoreHarness<SecurityRepository>;

const surfaceContractCases: readonly SecurityContractCase[] = [
  {
    title:
      "[unique] upsertActor is idempotent by key and actorsById resolves only existing ids",
    async run(h) {
      expect(await h.store.ping()).toBe(true);

      const first = await h.store.upsertActor(
        {
          key: "agent:auditor",
          kind: "agent",
          name: "Auditor",
          metadata: { harness: "codex" },
        },
        h.clock.now(),
      );

      h.clock.advance(2000);
      const updated = await h.store.upsertActor(
        { key: "agent:auditor", kind: "agent", name: "Auditor v2" },
        h.clock.now(),
      );
      expect(updated.id).toBe(first.id);
      expect(updated.name).toBe("Auditor v2");
      expect(updated.lastSeenAt.getTime()).toBe(h.clock.nowMs());

      const lookup = await h.store.actorsById([first.id, crypto.randomUUID()]);
      expect(lookup.size).toBe(1);
      expect(lookup.get(first.id)?.name).toBe("Auditor v2");
      const empty = await h.store.actorsById([]);
      expect(empty.size).toBe(0);
    },
  },
  {
    title:
      "[unique] projects and submodules upsert idempotently by slug, sort deterministically, and cascade on delete",
    async run(h) {
      const beta = await h.store.upsertProject({
        id: crypto.randomUUID(),
        slug: "beta",
        name: "Beta",
        now: h.clock.now(),
      });
      const alpha = await h.store.upsertProject({
        id: crypto.randomUUID(),
        slug: "alpha",
        name: "Alpha",
        now: h.clock.now(),
      });

      h.clock.advance(1000);
      const alphaUpdated = await h.store.upsertProject({
        id: crypto.randomUUID(),
        slug: "alpha",
        name: "Alpha Renamed",
        description: "Updated desc",
        now: h.clock.now(),
      });
      expect(alphaUpdated.id).toBe(alpha.id);
      expect(alphaUpdated.name).toBe("Alpha Renamed");
      expect(alphaUpdated.description).toBe("Updated desc");

      const bySlug = await h.store.findProjectBySlug("alpha");
      const byId = await h.store.findProjectById(beta.id);
      expect(bySlug?.id).toBe(alpha.id);
      expect(byId?.slug).toBe("beta");
      expect(await h.store.findProjectBySlug("missing")).toBeNull();
      expect(await h.store.findProjectById(crypto.randomUUID())).toBeNull();

      const subSecond = await h.store.upsertSubmodule({
        id: crypto.randomUUID(),
        projectId: alpha.id,
        slug: "worker",
        name: "Worker",
        sortOrder: 2,
        now: h.clock.now(),
      });
      const subFirst = await h.store.upsertSubmodule({
        id: crypto.randomUUID(),
        projectId: alpha.id,
        slug: "edge",
        name: "Edge",
        sortOrder: 1,
        now: h.clock.now(),
      });

      const subs = await h.store.listSubmodules(alpha.id);
      expect(subs.map((item) => item.id)).toEqual([subFirst.id, subSecond.id]);
      const foundSubSlug = await h.store.findSubmoduleBySlug(alpha.id, "edge");
      const foundSubId = await h.store.findSubmoduleById(subSecond.id);
      expect(foundSubSlug?.id).toBe(subFirst.id);
      expect(foundSubId?.slug).toBe("worker");

      await h.store.deleteProject(alpha.id);
      expect(await h.store.findProjectById(alpha.id)).toBeNull();
      expect(await h.store.findSubmoduleById(subFirst.id)).toBeNull();
      expect(await h.store.listSubmodules(alpha.id)).toEqual([]);

      await expect(h.store.deleteProject(crypto.randomUUID())).rejects.toThrow(
        NotFoundError,
      );
      await expect(
        h.store.deleteSubmodule(crypto.randomUUID()),
      ).rejects.toThrow(NotFoundError);
    },
  },
  {
    title:
      "[case] points upsert by (projectId, key), filter by lane/status/case-insensitive search, and markPointsStale",
    async run(h) {
      const { actor, project, submodule } = await seedProjectAndSubmodule(h);

      const inserted = await h.store.upsertPoints([
        {
          id: crypto.randomUUID(),
          projectId: project.id,
          submoduleId: submodule.id,
          key: "api:webhook",
          lane: "entry_point",
          title: "GitHub Webhook Endpoint",
          filePath: "packages/api/src/webhook.ts",
          symbol: "handleWebhook",
          status: "verified",
          verifiedCommit: "abc1234",
          verifiedAt: h.clock.now(),
          verifiedByActorId: actor.id,
          now: h.clock.now(),
        },
        {
          id: crypto.randomUUID(),
          projectId: project.id,
          submoduleId: submodule.id,
          key: "api:sql-exec",
          lane: "sink",
          title: "Raw SQL Executor",
          filePath: "packages/api/src/db.ts",
          status: "unverified",
          now: h.clock.now(),
        },
      ]);
      const [webhookPoint, sinkPoint] = inserted;
      if (webhookPoint === undefined || sinkPoint === undefined) {
        throw new Error("expected two inserted points");
      }

      h.clock.advance(1000);
      const [upserted] = await h.store.upsertPoints([
        {
          id: crypto.randomUUID(),
          projectId: project.id,
          submoduleId: submodule.id,
          key: "api:webhook",
          lane: "entry_point",
          title: "GitHub Webhook Handler",
          filePath: "packages/api/src/webhook.ts",
          now: h.clock.now(),
        },
      ]);
      expect(upserted?.id).toBe(webhookPoint.id);
      expect(upserted?.title).toBe("GitHub Webhook Handler");

      const bySearch = await h.store.listPoints({
        projectId: project.id,
        search: "webhook",
      });
      expect(bySearch.map((point) => point.id)).toEqual([webhookPoint.id]);

      const byLane = await h.store.listPoints({
        projectId: project.id,
        lane: "sink",
      });
      expect(byLane.map((point) => point.id)).toEqual([sinkPoint.id]);

      const byIds = await h.store.findPointsByIds([
        webhookPoint.id,
        crypto.randomUUID(),
      ]);
      expect(byIds.map((point) => point.id)).toEqual([webhookPoint.id]);

      h.clock.advance(1000);
      const marked = await h.store.markPointsStale(
        [webhookPoint.id],
        h.clock.now(),
        "webhook.ts modified in HEAD",
      );
      expect(marked).toEqual([webhookPoint.id]);
      const reloaded = await h.store.findPointById(webhookPoint.id);
      expect(reloaded?.status).toBe("stale");
      expect(reloaded?.notes).toContain("webhook.ts modified in HEAD");
    },
  },
  {
    title:
      "[unique] connections upsert idempotently, list for both endpoints, and delete cleanly",
    async run(h) {
      const { project, submodule } = await seedProjectAndSubmodule(h);

      const [entry, sink] = await h.store.upsertPoints([
        {
          id: crypto.randomUUID(),
          projectId: project.id,
          submoduleId: submodule.id,
          key: "ep:1",
          lane: "entry_point",
          title: "Entry",
          filePath: "src/entry.ts",
          now: h.clock.now(),
        },
        {
          id: crypto.randomUUID(),
          projectId: project.id,
          submoduleId: submodule.id,
          key: "sink:1",
          lane: "sink",
          title: "Sink",
          filePath: "src/sink.ts",
          now: h.clock.now(),
        },
      ]);
      if (entry === undefined || sink === undefined) {
        throw new Error("expected two points");
      }

      const first = await h.store.upsertConnection({
        id: crypto.randomUUID(),
        projectId: project.id,
        fromPointId: entry.id,
        toPointId: sink.id,
        relation: "calls",
        note: "initial",
        now: h.clock.now(),
      });

      const second = await h.store.upsertConnection({
        id: crypto.randomUUID(),
        projectId: project.id,
        fromPointId: entry.id,
        toPointId: sink.id,
        relation: "calls",
        note: "updated note",
        now: h.clock.now(),
      });
      expect(second.id).toBe(first.id);
      expect(second.note).toBe("updated note");

      const fromList = await h.store.listConnectionsForPoint(entry.id);
      const toList = await h.store.listConnectionsForPoint(sink.id);
      expect(fromList.map((conn) => conn.id)).toEqual([first.id]);
      expect(toList.map((conn) => conn.id)).toEqual([first.id]);

      await h.store.deleteConnection(first.id);
      expect(await h.store.findConnectionById(first.id)).toBeNull();
      await expect(
        h.store.deleteConnection(crypto.randomUUID()),
      ).rejects.toThrow(NotFoundError);
    },
  },
];

const allCases: readonly SecurityContractCase[] = [
  ...surfaceContractCases,
  ...securityRecordsContractCases,
];

export function describeSecurityRepositoryContract(
  label: string,
  make: () => Promise<SecurityHarness>,
): void {
  describe(`SecurityRepository contract (${label})`, () => {
    for (const testCase of allCases) {
      it(testCase.title, () => runStoreContractCase(make, testCase.run));
    }
  });
}
