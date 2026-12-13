import { expect, test, vi } from "vitest";

const mock = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("#lib/delivery/client.ts", () => ({ deliveryRequest: mock.request }));
import { imageRefreshDeliveryActivities as activities } from "./client.ts";

test("passes the service and verified source into Delivery's intent contract", async () => {
  const input = {
    requestId: "c0c988d5-1111-4111-8111-111111111111",
    serviceId: "svc-a",
    sourceRevision: "a".repeat(40),
    sourceCiUrl: "https://ci.example/repos/1/pipeline/9",
  };
  mock.request.mockResolvedValue({
    id: input.requestId,
    serviceId: input.serviceId,
    sourceRevision: input.sourceRevision,
    sourceCiUrl: input.sourceCiUrl,
    runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"b".repeat(64)}`,
    jobNamespace: null,
    jobName: null,
    jobUid: null,
    specFingerprint: null,
    state: "requested",
  });
  await activities.createImageRefreshIntent(input);
  expect(mock.request).toHaveBeenCalledWith(
    "image-refresh/intents",
    expect.anything(),
    input,
  );
});

test("discovers services for the selected immutable source", async () => {
  const sha = "a".repeat(40);
  mock.request.mockResolvedValue({ services: ["svc-a", "svc-b"] });
  expect(await activities.listImageRefreshServices(sha)).toEqual([
    "svc-a",
    "svc-b",
  ]);
  expect(mock.request).toHaveBeenLastCalledWith(
    `image-refresh/services?sourceRevision=${sha}`,
    expect.anything(),
  );
});

test("terminal recovery uses the Delivery owner credential and checks the exact result", async () => {
  const id = "c0c988d5-1111-4111-8111-111111111111";
  mock.request.mockResolvedValue({ id, state: "canceled" });
  await activities.recoverTerminalImageRefreshIntent(id);
  expect(mock.request).toHaveBeenLastCalledWith(
    `image-refresh/intents/${id}/recover-terminal`,
    expect.anything(),
    {},
  );
  mock.request.mockResolvedValue({ id, state: "bound" });
  await expect(
    activities.recoverTerminalImageRefreshIntent(id),
  ).rejects.toThrow("mismatched terminal recovery");
  mock.request.mockResolvedValue({
    id: "00000000-0000-4000-8000-000000000001",
    state: "canceled",
  });
  await expect(
    activities.recoverTerminalImageRefreshIntent(id),
  ).rejects.toThrow("mismatched terminal recovery");
});

test("settlement recognizes terminal recovery and preserves errors without confirmed cancellation", async () => {
  const id = "c0c988d5-1111-4111-8111-111111111111";
  mock.request.mockResolvedValueOnce({ id, state: "canceled" });
  await expect(activities.settleImageRefreshIntent(id)).resolves.toMatchObject({
    state: "canceled",
  });
  const unavailable = new Error("source unavailable");
  mock.request
    .mockRejectedValueOnce(unavailable)
    .mockResolvedValueOnce({ id, state: "canceled" });
  await expect(activities.settleImageRefreshIntent(id)).resolves.toMatchObject({
    state: "canceled",
  });
  mock.request
    .mockRejectedValueOnce(unavailable)
    .mockResolvedValueOnce({ id, state: "bound" });
  await expect(activities.settleImageRefreshIntent(id)).rejects.toBe(
    unavailable,
  );
  mock.request
    .mockRejectedValueOnce(unavailable)
    .mockRejectedValueOnce(new Error("read unavailable"));
  await expect(activities.settleImageRefreshIntent(id)).rejects.toBe(
    unavailable,
  );
});
