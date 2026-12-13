import { expect, test } from "vitest";
import { useDeliveryHttp } from "#testing/delivery-http-fixture.ts";
import { StaleImageRefreshSource } from "#infrastructure/image-refresh/image-refresh-verifier.ts";
import { recoverTerminalImageRefresh } from "#infrastructure/image-refresh/image-refresh-terminal-recovery.ts";

const context: ReturnType<typeof useDeliveryHttp> = useDeliveryHttp({
  machineCredentials: [
    {
      token: "x".repeat(32),
      principal: {
        id: "executor",
        kind: "machine",
        scopes: ["read", "execute"],
      },
    },
    {
      token: "y".repeat(32),
      principal: { id: "other", kind: "machine", scopes: ["read", "execute"] },
    },
  ],
  writesEnabled: true,
  defaultToken: "unused",
  imageRefresh: {
    verifySource: () => Promise.reject(new StaleImageRefreshSource()),
    freeze: () =>
      Promise.reject(new Error("A stale request must not freeze an inventory")),
    verifyJob: () => Promise.reject(new Error("Unexpected job verification")),
    services: () => Promise.resolve(["arcade", "delivery"]),
    recoverTerminal: (id, principal) =>
      recoverTerminalImageRefresh(
        context.cluster.database,
        id,
        principal.id,
        () => Promise.resolve(),
      ),
  },
});

test("terminal recovery requires the owning machine executor", async () => {
  const id = "00000000-0000-4000-8000-000000000002";
  await context.cluster.database.imageRefreshIntent.create({
    data: {
      id,
      serviceId: "arcade",
      sourceRevision: "a".repeat(40),
      sourceCiUrl: "https://ci.example/repos/1/pipeline/1",
      sourcePipelineNumber: 1,
      runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"c".repeat(64)}`,
      originalArtifacts: [],
      targets: ["arcade"],
      requestedBy: "executor",
      state: "bound",
      jobUid: "job",
    },
  });
  const path = `/api/v1/image-refresh/intents/${id}/recover-terminal`;
  const anonymous = await context.app.request(path, { method: "POST" });
  expect(anonymous.status).toBe(401);
  const other = await context.app.request(path, {
    method: "POST",
    headers: { Authorization: `Bearer ${"y".repeat(32)}` },
  });
  expect(other.status).toBe(403);
  const response = await context.app.request(path, {
    method: "POST",
    headers: { Authorization: `Bearer ${"x".repeat(32)}` },
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ state: "canceled" });
});

test("service discovery is read-only, authenticated, and bound to a valid source revision", async () => {
  const path = `/api/v1/image-refresh/services?sourceRevision=${"a".repeat(40)}`;
  const anonymous = await context.app.request(path);
  expect(anonymous.status).toBe(401);
  const headers = { Authorization: `Bearer ${"x".repeat(32)}` };
  const available = await context.app.request(path, { headers });
  expect(await available.json()).toEqual({ services: ["arcade", "delivery"] });
  const invalid = await context.app.request(
    "/api/v1/image-refresh/services?sourceRevision=bad",
    { headers },
  );
  expect(invalid.status).toBe(400);
  expect(await context.cluster.database.imageRefreshIntent.count()).toBe(0);
});

test("rejects stale admission with HTTP 409 without creating an intent", async () => {
  const response = await context.app.request("/api/v1/image-refresh/intents", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${"x".repeat(32)}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      requestId: "00000000-0000-4000-8000-000000000005",
      serviceId: "arcade",
      sourceRevision: "a".repeat(40),
      sourceCiUrl: "https://ci.example/repos/1/pipeline/1",
    }),
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    error: { code: "SOURCE_SUPERSEDED" },
  });
  expect(await context.cluster.database.imageRefreshIntent.count()).toBe(0);
});

test("only the owner can discover an active intent for durable recovery", async () => {
  const path = "/api/v1/image-refresh/intents/active";
  const headers = { Authorization: `Bearer ${"x".repeat(32)}` };
  const empty = await context.app.request(path, { headers });
  expect(await empty.json()).toBeNull();
  await context.cluster.database.imageRefreshIntent.create({
    data: {
      id: "00000000-0000-4000-8000-000000000001",
      serviceId: "arcade",
      sourceRevision: "a".repeat(40),
      sourceCiUrl: "https://ci.example/repos/1/pipeline/1",
      sourcePipelineNumber: 1,
      runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"c".repeat(64)}`,
      originalArtifacts: [],
      targets: ["arcade"],
      requestedBy: "executor",
      state: "bound",
      jobUid: "job",
    },
  });
  const active = await context.app.request(path, { headers });
  expect(await active.json()).toMatchObject({ state: "bound", jobUid: "job" });
  const other = await context.app.request(path, {
    headers: { Authorization: `Bearer ${"y".repeat(32)}` },
  });
  expect(other.status).toBe(403);
});
const path =
  "/api/v1/image-refresh/intents/c0c988d5-1111-4111-8111-111111111111/authorized-job";

test("the ordinary HTTP app rejects pod tokens", async () => {
  const noBearer = await context.app.request(path);
  expect(noBearer.status).toBe(401);
  const response = await context.app.request(path, {
    headers: { Authorization: "Bearer test-pod-token" },
  });
  expect(response.status).toBe(401);
  expect(await response.text()).not.toContain("test-pod-token");
});

test("ordinary callers cannot reach refresh admission without an executor", async () => {
  const response = await context.app.request("/api/v1/image-refresh/intents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  expect(response.status).toBe(401);
});
