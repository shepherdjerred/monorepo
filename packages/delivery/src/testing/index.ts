export { createTestDatabase } from "./postgres.ts";
export {
  seedDelivery,
  testExecutor,
  testOperator,
  testPublisher,
} from "./seed.ts";
export { Delivery } from "#infrastructure/delivery.ts";
export { createApp } from "#server/app.ts";
export { createRecoveryInspector } from "#infrastructure/recovery.ts";
export { freshWorkerProof, workerFixture } from "./worker-fixture.ts";
export { platformFixture } from "./platform-fixture.ts";
export { controlPlaneFixture } from "./control-plane-fixture.ts";

/** Test-only: read Applications from a fake API that serves `/api/v1/applications/:name`. */
export function fakeApplicationReader(origin: string, token: string) {
  return async (name: string): Promise<unknown> => {
    const response = await fetch(
      new URL(`/api/v1/applications/${encodeURIComponent(name)}`, origin),
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (response.status === 404) return null;
    if (!response.ok)
      throw new Error(
        `Fake Application read failed (${String(response.status)})`,
      );
    const body: unknown = await response.json();
    return body;
  };
}
