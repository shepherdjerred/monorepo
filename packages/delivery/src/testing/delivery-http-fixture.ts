import { afterAll, beforeAll, beforeEach } from "vitest";
import type { RuntimeConfig } from "#infrastructure/config.ts";
import { Delivery } from "#infrastructure/delivery.ts";
import { createApp } from "#server/app.ts";
import { createDeliveryClient } from "#shared/client.ts";
import type { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import { createTestDatabase } from "./postgres.ts";
import { registerTestServices } from "./services.ts";

type TestCluster = Awaited<ReturnType<typeof createTestDatabase>>;

/**
 * Empties every Delivery-owned table so each test starts from a blank control
 * plane, then registers the test catalog's services as a reconcile would.
 */
export async function resetDeliveryTables(
  database: TestCluster["database"],
  catalog?: ServiceIndex,
) {
  await database.$executeRawUnsafe(
    'TRUNCATE "Service", "Configuration", "TargetLock", "PlatformLock", "RecoveryIntent", "PrerequisiteEdge", "MonitorObservation", "ComponentReference", "Outbox", "Evidence", "Approval", "Stage", "Deployment", "Environment", "Pipeline", "VersionSetEntry", "VersionSet", "Artifact", "Build", "ImageRefreshIntent", "Request", "Audit" CASCADE',
  );
  await registerTestServices(database, catalog);
}

/**
 * Each calling test file owns one disposable cluster, a Delivery over it, and
 * the real HTTP application served in-process with no operators and no trusted
 * proxies. `client()` speaks to that application as `defaultToken`'s principal.
 */
export function useDeliveryHttp(options: {
  machineCredentials: RuntimeConfig["machineCredentials"];
  writesEnabled: boolean;
  defaultToken: string;
  qualifyBuild?: Parameters<typeof createApp>[0]["qualifyBuild"];
  imageRefresh?: Parameters<typeof createApp>[0]["imageRefresh"];
  imageRefreshReady?: () => boolean | Promise<boolean>;
}) {
  let cluster: TestCluster | undefined;
  let delivery: Delivery;
  let app: ReturnType<typeof createApp>;
  beforeAll(async () => {
    const created = await createTestDatabase();
    cluster = created;
    delivery = new Delivery(created.database);
    app = createApp({
      delivery,
      ciOrigin: "https://woodpecker.sjer.red",
      ciRepositoryId: 1,
      qualifyBuild: options.qualifyBuild ?? (() => Promise.resolve("pending")),
      ...(options.imageRefresh === undefined
        ? {}
        : { imageRefresh: options.imageRefresh }),
      ...(options.imageRefreshReady === undefined
        ? {}
        : { imageRefreshReady: options.imageRefreshReady }),
      peerAddress: () => "127.0.0.1",
      config: {
        publicOrigin: "http://delivery.test",
        machineCredentials: options.machineCredentials,
        writesEnabled: () => Promise.resolve(options.writesEnabled),
        enabledEnvironments: () => Promise.resolve([]),
        trustedProxyAddresses: () => Promise.resolve([]),
        operatorLogins: () => Promise.resolve([]),
      },
    });
  }, 60_000);
  afterAll(async () => {
    await cluster?.close();
  });
  beforeEach(async () => {
    if (cluster === undefined)
      throw new Error("The delivery HTTP cluster starts in beforeAll");
    await resetDeliveryTables(cluster.database);
  });
  return {
    get cluster() {
      if (cluster === undefined)
        throw new Error("The delivery HTTP cluster starts in beforeAll");
      return cluster;
    },
    get delivery() {
      return delivery;
    },
    get app() {
      return app;
    },
    client: (token = options.defaultToken) =>
      createDeliveryClient({
        baseUrl: "http://delivery.test",
        headers: { Authorization: `Bearer ${token}` },
        fetch: (input, init) => Promise.resolve(app.request(input, init)),
      }),
  };
}
