import { expect, test } from "vitest";
import { z } from "zod";
import { MediaError } from "#application/errors.ts";
import { createMediaApp } from "#server/app.ts";
import { fixture, headers } from "#server/http.test-support.ts";
import { mediaRequestFailure } from "#server/validation.ts";
import { RequestTelemetry } from "./request-telemetry.ts";

function setup() {
  const { dependencies } = fixture();
  const lines: Record<string, unknown>[] = [];
  let now = 0;
  const telemetry = new RequestTelemetry(
    (entry) => lines.push(entry),
    () => now,
  );
  dependencies.onError = (error, id) =>
    lines.push(mediaRequestFailure(error, id));
  const app = createMediaApp({ ...dependencies, telemetry });
  telemetry.register(app.routes);
  return {
    app,
    dependencies,
    lines,
    telemetry,
    wait: (milliseconds: number) => {
      now += milliseconds;
    },
  };
}

const requests = (outcome: string) =>
  `media_http_requests_total{method="GET",route="/api/v1/requests",outcome="${outcome}"}`;

test("a broken read names its route, the field and the code, and never the value", async () => {
  const t = setup();
  t.dependencies.media.listRequests = () => {
    z.array(z.object({ from: z.string() })).parse([{ from: 20_261_224 }]);
    throw new Error("unreachable");
  };
  // Every route is known before anybody asks, so an alert sees the first failure.
  expect(t.telemetry.render()).toContain(`${requests("failed")} 0`);

  const answer = await t.app.request("/api/v1/requests", { headers });

  expect(answer.status).toBe(500);
  const requestId = answer.headers.get("x-request-id");
  expect(t.lines).toEqual([
    expect.objectContaining({
      event: "media_request_failed",
      requestId,
      error: "ZodError",
      fields: "0.from: invalid_type",
    }),
    {
      event: "media_request_answered_error",
      requestId,
      method: "GET",
      route: "/api/v1/requests",
      status: 500,
      milliseconds: 0,
    },
  ]);
  expect(JSON.stringify(t.lines)).not.toContain("20261224");
  expect(t.telemetry.render()).toContain(`${requests("failed")} 1`);
});

test("a slow read is counted and logged; an ordinary one is only counted", async () => {
  const t = setup();
  const list = t.dependencies.media.listRequests;
  await t.app.request("/api/v1/requests", { headers });
  expect(t.lines).toEqual([]);
  t.dependencies.media.listRequests = (actor) => {
    t.wait(8000);
    return list(actor);
  };
  await t.app.request("/api/v1/requests", { headers });
  expect(t.lines).toEqual([
    expect.objectContaining({
      event: "media_request_slow",
      route: "/api/v1/requests",
      milliseconds: 8000,
    }),
  ]);
  expect(t.telemetry.render()).toContain(`${requests("ok")} 1`);
  expect(t.telemetry.render()).toContain(`${requests("slow")} 1`);
  expect(t.telemetry.render()).toContain(
    'media_http_request_seconds_total{method="GET",route="/api/v1/requests"} 8',
  );
});

test("a refused read is counted and logged instead of appearing ok", async () => {
  const t = setup();
  expect(t.telemetry.render()).toContain(`${requests("refused")} 0`);
  t.dependencies.media.listRequests = () =>
    Promise.reject(
      new MediaError(
        "plex_library_access_required",
        "Plex library access is required",
        403,
      ),
    );

  const answer = await t.app.request("/api/v1/requests", { headers });

  expect(answer.status).toBe(403);
  const requestId = answer.headers.get("x-request-id");
  expect(t.lines).toEqual([
    {
      event: "media_request_refused",
      requestId,
      method: "GET",
      route: "/api/v1/requests",
      status: 403,
      milliseconds: 0,
    },
  ]);
  expect(t.telemetry.render()).toContain(`${requests("refused")} 1`);
  expect(t.telemetry.render()).toContain(`${requests("ok")} 0`);
});

test("a 429 rate-limited response is counted and logged as refused", async () => {
  const t = setup();
  t.dependencies.media.listRequests = () =>
    Promise.reject(
      new MediaError(
        "too_many_logins",
        "Too many sign-ins in progress; try again shortly",
        429,
      ),
    );

  const answer = await t.app.request("/api/v1/requests", { headers });

  expect(answer.status).toBe(429);
  const requestId = answer.headers.get("x-request-id");
  expect(t.lines).toEqual([
    {
      event: "media_request_refused",
      requestId,
      method: "GET",
      route: "/api/v1/requests",
      status: 429,
      milliseconds: 0,
    },
  ]);
  expect(t.telemetry.render()).toContain(`${requests("refused")} 1`);
  expect(t.telemetry.render()).toContain(`${requests("ok")} 0`);
});

test("an id in the address and an unknown address add no labels", async () => {
  const t = setup();
  const before = t.telemetry.render().split("\n").length;
  await t.app.request("/api/v1/media/some-private-id", { headers });
  await t.app.request("/api/v1/nowhere", { headers });
  const after = t.telemetry.render();
  expect(after.split("\n")).toHaveLength(before);
  expect(after).not.toContain("some-private-id");
  expect(after).toContain('route="/api/v1/media/:id"');
});

test("an error logs its code and source line, never its message", () => {
  const error = Object.assign(new Error("password=hunter2"), { code: "P2028" });
  const line = mediaRequestFailure(error, "r-1");
  expect(line).toMatchObject({
    error: "Error",
    code: "P2028",
    at: expect.stringContaining("src/server/http/request-telemetry.test.ts"),
  });
  expect(JSON.stringify(line)).not.toContain("hunter2");
});
