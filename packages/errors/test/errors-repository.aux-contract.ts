/**
 * Paging, outbox, verification, and timestamp cases for the
 * `ErrorsRepository` contract.
 */
import type { StoreHarness } from "@shepherdjerred/test-postgres/contract";
import { expect } from "vitest";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import type { ErrorsRepository } from "#infrastructure/repository-types.ts";

export type ErrorsContractCase = {
  readonly title: string;
  readonly run: (h: StoreHarness<ErrorsRepository>) => Promise<void>;
};

export function makeContractEvent(overrides: {
  readonly eventId: string;
  readonly timestamp: Date;
  readonly type?: string;
  readonly value?: string;
  readonly level?: string;
  readonly release?: string;
  readonly environment?: string;
}) {
  return normalizeSentryEventPayload({
    event_id: overrides.eventId,
    timestamp: overrides.timestamp.toISOString(),
    level: overrides.level ?? "error",
    release: overrides.release ?? "2026.11.27",
    environment: overrides.environment ?? "production",
    exception: {
      values: [
        {
          type: overrides.type ?? "TypeError",
          value: overrides.value ?? "Cannot read properties of undefined",
          stacktrace: {
            frames: [
              {
                filename: "src/app.ts",
                function: "handleRequest",
                lineno: 42,
                colno: 11,
                in_app: true,
              },
            ],
          },
        },
      ],
    },
  });
}

export const errorsAuxContractCases: readonly ErrorsContractCase[] = [
  {
    title:
      "[page] listEvents paginates stably with cursor and limit and getEvent resolves by id or eventId",
    async run(h) {
      const project = await h.store.createProject({
        name: "Paging Service",
        alertOnNewIssue: false,
        alertOnRegression: false,
        retentionMaxEvents: 50,
      });

      let issueId = "";
      for (let i = 1; i <= 3; i += 1) {
        h.clock.advance(1000);
        const res = await h.store.ingestEvent({
          projectId: project.id,
          publicKey: project.publicKey,
          normalizedEvent: makeContractEvent({
            eventId: `evt_page_${String(i)}`,
            timestamp: h.clock.now(),
          }),
        });
        if (res.status !== "accepted") throw new Error("expected accepted");
        issueId = res.issueId;
      }

      const page1 = await h.store.listEvents(issueId, { limit: 2 });
      expect(page1?.items).toHaveLength(2);
      expect(page1?.nextCursor).not.toBeNull();

      const page2 = await h.store.listEvents(issueId, {
        limit: 2,
        cursor: page1?.nextCursor ?? undefined,
      });
      expect(page2?.items).toHaveLength(1);
      expect(page2?.nextCursor).toBeNull();

      const allEventIds = [
        ...(page1?.items ?? []),
        ...(page2?.items ?? []),
      ].map((e) => e.eventId);
      expect(allEventIds).toEqual(["evt_page_3", "evt_page_2", "evt_page_1"]);

      const byEventId = await h.store.getEvent("evt_page_2");
      expect(byEventId?.eventId).toBe("evt_page_2");
      expect(await h.store.getEvent("missing_evt")).toBeNull();
    },
  },
  {
    title:
      "[txn] outbox claim, fail with backoff, and complete follow the delivery lifecycle",
    async run(h) {
      const project = await h.store.createProject({
        name: "Outbox Service",
        alertOnNewIssue: true,
        alertOnRegression: true,
        retentionMaxEvents: 50,
      });

      const ingested = await h.store.ingestEvent({
        projectId: project.id,
        publicKey: project.publicKey,
        normalizedEvent: makeContractEvent({
          eventId: "evt_outbox_1",
          timestamp: h.clock.now(),
        }),
      });
      if (ingested.status !== "accepted") throw new Error("expected accepted");
      expect(ingested.outboxId).not.toBeNull();

      const claimed = await h.store.claimPendingOutbox(10, h.clock.now());
      expect(claimed).toHaveLength(1);
      const item = claimed[0];
      if (item === undefined) throw new Error("expected claimed outbox item");
      expect(item.kind).toBe("NEW_ISSUE");

      const retryAt = new Date(h.clock.nowMs() + 60_000);
      await h.store.failOutbox(item.id, "SMTP timeout", retryAt);
      expect(await h.store.claimPendingOutbox(10, h.clock.now())).toEqual([]);

      h.clock.set(retryAt);
      const retried = await h.store.claimPendingOutbox(10, h.clock.now());
      expect(retried).toHaveLength(1);

      await h.store.completeOutbox(item.id, h.clock.now());
      expect(await h.store.claimPendingOutbox(10, h.clock.now())).toEqual([]);
    },
  },
  {
    title:
      "[unique] releases, check-ins, self-tests, and source maps round-trip and upsert cleanly",
    async run(h) {
      const project = await h.store.createProject({
        name: "Verify Service",
        alertOnNewIssue: false,
        alertOnRegression: false,
        retentionMaxEvents: 50,
      });

      const release = await h.store.createRelease({
        project: project.slug,
        version: "1.2.3",
      });
      expect(release?.version).toBe("1.2.3");
      const releases = await h.store.listReleases(project.slug);
      expect(releases.items.map((r) => r.version)).toEqual(["1.2.3"]);

      const checkIn = await h.store.recordCheckIn({
        projectId: project.id,
        component: "worker",
        release: "1.2.3",
        environment: "production",
        checkedInAt: h.clock.now(),
      });
      expect(checkIn?.component).toBe("worker");
      const checkIns = await h.store.listCheckIns({ project: project.slug });
      expect(checkIns.items).toHaveLength(1);

      const selfTest = await h.store.recordSelfTest({
        projectId: project.id,
        eventId: "evt_selftest_1",
        component: "worker",
        release: "1.2.3",
        environment: "production",
        receivedFields: {
          hasException: true,
          hasMessage: false,
          hasRelease: true,
          hasEnvironment: true,
          hasComponent: true,
          hasTraceId: false,
          hasStacktrace: true,
          tagKeys: ["component"],
        },
        verifiedAt: h.clock.now(),
      });
      expect(selfTest?.eventId).toBe("evt_selftest_1");
      const selfTests = await h.store.listSelfTests({ project: project.slug });
      expect(selfTests.items).toHaveLength(1);

      const mapJson = JSON.stringify({
        version: 3,
        sources: ["src/index.ts"],
        names: [],
        mappings: "AAAA",
      });
      const sm = await h.store.upsertSourceMap({
        project: project.slug,
        release: "1.2.3",
        fileUrl: "~/dist/index.js",
        mapJson,
        sizeBytes: mapJson.length,
      });
      expect(sm?.fileUrl).toBe("~/dist/index.js");
      const maps = await h.store.getSourceMapsForRelease(project.id, "1.2.3");
      expect(maps).toHaveLength(1);
    },
  },
  {
    title:
      "[time] millisecond UTC timestamps round-trip on ingested events and check-ins",
    async run(h) {
      const exactMs = h.clock.nowMs();
      expect(exactMs % 1000).toBe(123);

      const project = await h.store.createProject({
        name: "Time Service",
        alertOnNewIssue: false,
        alertOnRegression: false,
        retentionMaxEvents: 50,
      });
      const ingested = await h.store.ingestEvent({
        projectId: project.id,
        publicKey: project.publicKey,
        normalizedEvent: makeContractEvent({
          eventId: "evt_time_1",
          timestamp: h.clock.now(),
        }),
      });
      if (ingested.status !== "accepted") throw new Error("expected accepted");

      const detail = await h.store.getEvent("evt_time_1");
      if (detail === null) throw new Error("expected event detail");
      expect(Date.parse(detail.timestamp)).toBe(exactMs);

      const checkIn = await h.store.recordCheckIn({
        projectId: project.id,
        component: "api",
        release: "1.0.0",
        environment: "production",
        checkedInAt: h.clock.now(),
      });
      if (checkIn === null) throw new Error("expected check-in");
      expect(Date.parse(checkIn.checkedInAt)).toBe(exactMs);
    },
  },
];
