import { expect, test, vi } from "vitest";
import { imageRefreshAuthorizationHandler } from "./image-refresh-authorization.ts";

test("dedicated TLS dispatch requires the bearer and passes only its bound request", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const url = `https://delivery-attestation.delivery.svc.cluster.local:7354/api/v1/image-refresh/intents/${id}/authorized-job`;
  const authorize = vi.fn(async () => ({ signature: "signed" }));
  const handler = imageRefreshAuthorizationHandler(authorize);
  const noBearer = await handler(new Request(url));
  expect(noBearer.status).toBe(401);
  const response = await handler(
    new Request(url, { headers: { Authorization: "Bearer pod-token" } }),
  );
  expect(response.status).toBe(200);
  expect(authorize).toHaveBeenCalledWith(id, "pod-token");
  const unavailable = await imageRefreshAuthorizationHandler(undefined)(
    new Request(url, { headers: { Authorization: "Bearer pod-token" } }),
  );
  expect(unavailable.status).toBe(503);
});
