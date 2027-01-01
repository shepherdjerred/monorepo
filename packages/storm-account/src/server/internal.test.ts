import { expect, test, vi } from "vitest";

const reportServerError = vi.hoisted(() => vi.fn());
vi.mock(
  import("@shepherdjerred/errors-config/server"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    reportServerError,
  }),
);

import { ChangeQueue } from "./change-queue.ts";
import { internalApp } from "./internal.ts";
import { AccountStore } from "./store.ts";
import { noCodes } from "./test-world.ts";

const TOKEN = "fake-test-token-used-only-in-internal-tests";

test("an unexpected internal failure is reported and stays private", async () => {
  const store = new AccountStore(":memory:");
  const app = internalApp(new ChangeQueue(store), TOKEN, noCodes(store));
  store.close();

  const response = await app.request("/internal/v1/changes", {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });

  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: "internal_error" });
  expect(reportServerError).toHaveBeenCalledOnce();
});
