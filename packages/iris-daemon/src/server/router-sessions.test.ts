import { describe, expect, test } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";
import { createIrisRouter } from "#src/server/router.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempHome = useTempDirFactory("iris-router-sessions-");

describe("sessions.setArchived and sessions.setPinned", () => {
  test("preserve historical updatedAt when archiving, unarchiving, pinning, and unpinning", async () => {
    const irisHome = await makeTempHome();
    const { config, store } = await createFixtureStore(irisHome);
    try {
      const target = new LocalJobsSeatbeltTarget(config);
      const runner = new FreeHandGatewayRunner({ config, store, target });
      const broker = new ApprovalBroker({ config, store });
      const caller = irisTrpc.createCallerFactory(createIrisRouter())({
        config,
        store,
        runner,
        broker,
      });

      const created = await store.createTopic({
        title: "Historical imported thread",
        modelId: config.defaultDeepModel,
        modelTier: "deep",
        ephemeral: false,
      });
      const historicalUpdatedAt = "2024-06-15T12:34:56.000Z";
      await store.saveSessionMeta({
        ...created,
        createdAt: "2024-06-15T12:00:00.000Z",
        updatedAt: historicalUpdatedAt,
      });

      const archived = await caller.sessions.setArchived({
        sessionId: created.id,
        archived: true,
      });
      expect(archived.archivedAt).not.toBeNull();
      expect(archived.pinned).toBe(false);
      expect(archived.updatedAt).toBe(historicalUpdatedAt);
      expect(store.getSession(created.id)?.updatedAt).toBe(historicalUpdatedAt);

      const unarchived = await caller.sessions.setArchived({
        sessionId: created.id,
        archived: false,
      });
      expect(unarchived.archivedAt).toBeNull();
      expect(unarchived.updatedAt).toBe(historicalUpdatedAt);
      expect(store.getSession(created.id)?.updatedAt).toBe(historicalUpdatedAt);

      await caller.sessions.setArchived({
        sessionId: created.id,
        archived: true,
      });
      const pinned = await caller.sessions.setPinned({
        sessionId: created.id,
        pinned: true,
      });
      expect(pinned.pinned).toBe(true);
      expect(pinned.archivedAt).toBeNull();
      expect(pinned.updatedAt).toBe(historicalUpdatedAt);
      expect(store.getSession(created.id)?.updatedAt).toBe(historicalUpdatedAt);

      const unpinned = await caller.sessions.setPinned({
        sessionId: created.id,
        pinned: false,
      });
      expect(unpinned.pinned).toBe(false);
      expect(unpinned.updatedAt).toBe(historicalUpdatedAt);
      expect(store.getSession(created.id)?.updatedAt).toBe(historicalUpdatedAt);
    } finally {
      store.close();
    }
  });
});
