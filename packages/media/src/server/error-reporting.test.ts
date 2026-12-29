import { listenForServerErrors } from "@shepherdjerred/bugsink-config/testing";
import { Hono } from "hono";
import { expect, onTestFinished, test } from "vitest";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import { reportMediaError } from "./error-reporting.ts";
import { mediaErrorResponse } from "./validation.ts";

test("mediaErrorResponse reports unexpected 5xx failures to Errors and skips MediaError refusals", async () => {
  const listener = listenForServerErrors();
  onTestFinished(listener.stop);

  const app = new Hono<{
    Variables: { actor: MediaActor; requestId: string };
  }>();
  app.use("*", async (c, next) => {
    c.set("requestId", "req-media-1");
    await next();
  });
  app.onError(
    mediaErrorResponse((error, requestId) => {
      reportMediaError(error, { requestId });
    }),
  );
  app.get("/refusal", () => {
    throw new MediaError("not_found", "Item not found", 404);
  });
  app.get("/crash", () => {
    throw new Error("database connection reset");
  });

  const refusal = await app.request("/refusal");
  const crash = await app.request("/crash");
  expect([refusal.status, crash.status]).toEqual([404, 500]);

  const events = await listener.sent();
  expect(events).toHaveLength(1);
  expect(events[0]?.message).toBe("database connection reset");
  expect(events[0]?.tags).toMatchObject({
    service: "media",
    requestId: "req-media-1",
  });
});
