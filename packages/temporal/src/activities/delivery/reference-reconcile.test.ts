import { afterEach, expect, test, vi } from "vitest";
import { reconcileQualifiedReferences } from "./dispatch.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("reconciliation posts with the Delivery executor credential and validates the receipt", async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ processed: 1, waiting: 2 }));
  vi.stubEnv("DELIVERY_API_URL", "https://delivery.example");
  vi.stubEnv("DELIVERY_EXECUTOR_TOKEN", "fixture-executor-token");
  vi.stubGlobal("fetch", fetchMock);
  expect(await reconcileQualifiedReferences()).toEqual({
    processed: 1,
    waiting: 2,
  });
  expect(fetchMock).toHaveBeenCalledWith(
    new URL(
      "https://delivery.example/api/v1/qualification/reconcile-references",
    ),
    expect.objectContaining({
      method: "POST",
      body: "{}",
      headers: {
        authorization: "Bearer fixture-executor-token",
        "content-type": "application/json",
      },
    }),
  );
});

test("malformed reconciliation receipts fail closed", async () => {
  vi.stubEnv("DELIVERY_API_URL", "https://delivery.example");
  vi.stubEnv("DELIVERY_EXECUTOR_TOKEN", "fixture-executor-token");
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ processed: 1, waiting: -1 })),
  );
  await expect(reconcileQualifiedReferences()).rejects.toThrow();
});
