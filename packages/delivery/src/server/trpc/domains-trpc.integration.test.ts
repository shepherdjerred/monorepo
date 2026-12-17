import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Delivery } from "#infrastructure/delivery.ts";
import { createTestDatabase } from "#testing/postgres.ts";
import { seedDelivery } from "#testing/seed.ts";
import {
  TRPC_TEST_TOKENS,
  bearerHeaders,
  createFullTestTrpcApp,
  createTestTrpcClient,
  expectTrpcRefusal,
  type TestTrpcApp,
} from "./trpc-test-harness.ts";

let cluster: Awaited<ReturnType<typeof createTestDatabase>>;
let delivery: Delivery;
let app: TestTrpcApp;

beforeAll(async () => {
  cluster = await createTestDatabase();
  delivery = new Delivery(cluster.database, 1);
  await seedDelivery(delivery);
  app = createFullTestTrpcApp(delivery, () => Promise.resolve(true));
}, 60_000);

afterAll(async () => {
  await cluster.close();
});

describe("Delivery-A2a domain tRPC sub-routers", () => {
  test("workers, workerRecovery, platform, platformRecovery and contentRecovery procedures", async () => {
    const admin = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.admin),
    );
    const executor = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.executor),
    );

    const retirement = await executor.workers.retirementCandidates.query();
    expect(retirement.environments).toEqual(expect.any(Array));
    const workerPending = await executor.workerRecovery.pending.query();
    expect(workerPending.intents).toEqual(expect.any(Array));
    const platformPending = await executor.platformRecovery.pending.query();
    expect(platformPending.intents).toEqual(expect.any(Array));

    // Scope & NOT_FOUND error mapping across domain sub-routers
    expect(
      await expectTrpcRefusal(
        admin.platform.plan.query({ id: "missing-plan" }),
      ),
    ).toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(
      await expectTrpcRefusal(
        executor.platform.plan.query({ id: "missing-plan" }),
      ),
    ).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(
      await expectTrpcRefusal(
        admin.contentRecovery.detail.query({ id: "missing-content-recovery" }),
      ),
    ).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(
      await expectTrpcRefusal(
        executor.workerRecovery.detail.query({ id: "missing-worker-recovery" }),
      ),
    ).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(
      await expectTrpcRefusal(
        executor.platformRecovery.detail.query({
          id: "missing-platform-recovery",
        }),
      ),
    ).toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  test("forum bundles and baselines end-to-end over tRPC", async () => {
    const executor = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.executor),
    );
    const publisher = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.publisher),
    );
    const publishOnly = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.publishOnly),
    );

    const baselinesPending = await executor.forum.pendingBaselines.query();
    expect(baselinesPending.intents).toEqual(expect.any(Array));

    const digestHex = "e".repeat(64);
    const manifestDigest = `sha256:${digestHex}`;
    const bundle = await publisher.forum.publishBundle.mutate({
      requestId: "trpc-forum-bundle-1",
      serviceId: "storm-forum",
      artifact: {
        id: "trpc-forum-bundle-art",
        component: "archive:forum-bundle",
        kind: "archive",
        uri: `s3://storm-forum-releases/releases/${digestHex}.zip`,
        digest: manifestDigest,
        version: "2.3.7",
        origin: {
          kind: "licensed-bundle",
          manifestDigest,
          xenforoVersion: "2.3.7",
          producerSourceRevision: "f".repeat(40),
        },
      },
    });
    const pendingBundles = await executor.forum.pendingBundles.query();
    expect(pendingBundles.builds.some((b) => b.id === bundle.buildId)).toBe(
      true,
    );
    const qualifiedBundle = await executor.forum.qualifyBundle.mutate({
      id: bundle.buildId,
    });
    expect(qualifiedBundle.status).toBe("verified");

    const foundBundle = await publishOnly.forum.qualifiedBundle.query({
      xenforoVersion: "2.3.7",
      manifestDigest,
    });
    expect(foundBundle.digest).toBe(manifestDigest);
  });

  test("imageRefresh readiness, services, createIntent, activeIntent, intent and cancelIntent", async () => {
    const admin = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.admin),
    );
    const executor = createTestTrpcClient(
      app,
      bearerHeaders(TRPC_TEST_TOKENS.executor),
    );

    expect(await admin.imageRefresh.readiness.query()).toEqual({
      ready: true,
      sourcePolicy: "head",
    });
    expect(
      await admin.imageRefresh.services.query({
        sourceRevision: "a".repeat(40),
      }),
    ).toEqual({ services: ["arcade"] });

    const refreshId = crypto.randomUUID();
    const createdIntent = await executor.imageRefresh.createIntent.mutate({
      requestId: refreshId,
      sourceRevision: "a".repeat(40),
      sourceCiUrl: "https://woodpecker.sjer.red/repos/1/pipeline/1",
      serviceId: "arcade",
    });
    expect(createdIntent.state).toBe("requested");
    const active = await executor.imageRefresh.activeIntent.query();
    expect(active?.id).toBe(createdIntent.id);
    const readIntent = await admin.imageRefresh.intent.query({
      id: createdIntent.id,
    });
    expect(readIntent.id).toBe(createdIntent.id);
    const canceled = await executor.imageRefresh.cancelIntent.mutate({
      id: createdIntent.id,
    });
    expect(canceled.state).toBe("canceled");
  });
});
