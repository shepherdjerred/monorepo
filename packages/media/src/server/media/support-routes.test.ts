import { expect, test, vi } from "vitest";
import { MediaError } from "#application/errors.ts";
import { createMediaApp } from "#server/app.ts";
import { actor, fixture, headers } from "#server/http.test-support.ts";
import type { MediaSupportIssuesPort } from "./support-routes.ts";

function setupApp(role: "member" | "owner", support?: MediaSupportIssuesPort) {
  const { dependencies } = fixture();
  const currentActor = { ...actor, role };
  dependencies.auth.authenticate = (token) =>
    token === "session-token"
      ? Promise.resolve({ actor: currentActor, csrfHash: "csrf-hash" })
      : Promise.reject(new MediaError("unauthenticated", "Sign in", 401));
  if (support !== undefined) dependencies.supportIssues = support;
  return createMediaApp(dependencies);
}

const supportCase = {
  id: "SUP-23",
  title: "Subtitles · Dune: Part Two",
  state: "needs-reply" as const,
  createdAt: "2026-12-21T00:00:00.000Z",
  updatedAt: "2026-12-21T00:00:00.000Z",
  messages: [],
};

function supportFixture() {
  const support: MediaSupportIssuesPort = {
    report: vi.fn(() => Promise.resolve({ id: supportCase.id, revision: 1 })),
    history: vi.fn(() => Promise.resolve([supportCase])),
    get: vi.fn(() => Promise.resolve(supportCase)),
    diagnostics: vi.fn(() =>
      Promise.reject(
        new MediaError(
          "support_diagnostics_not_found",
          "Support diagnostics not found",
          404,
        ),
      ),
    ),
  };
  return { app: setupApp("member", support), support };
}

test("Media writes reports through the authenticated Support reporter", async () => {
  const { app, support } = supportFixture();
  const origin = "https://media.example.test";
  const reportPath = `${origin}/api/v1/support/media/media-1/reports`;
  const body = {
    category: "subtitles",
    description: "Captions are delayed.",
    episodeNumber: 3,
  };
  const request = {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": "retry-key" },
    body: JSON.stringify(body),
  };
  const withoutKey = new Headers(headers);
  withoutKey.delete("Idempotency-Key");
  expect(
    await app.request(reportPath, { ...request, headers: withoutKey }),
  ).toHaveProperty("status", 400);
  expect(
    await app.request(reportPath, {
      ...request,
      headers: {
        Origin: headers.Origin,
        Cookie: headers.Cookie,
        "Idempotency-Key": "retry-key",
      },
    }),
  ).toHaveProperty("status", 403);
  const reply = await app.request(reportPath, request);
  expect(reply.status).toBe(201);
  expect(await reply.json()).toEqual({ id: supportCase.id, revision: 1 });
  expect(await app.request(reportPath, request)).toHaveProperty("status", 201);
  expect(support.report).toHaveBeenCalledTimes(2);
  expect(support.report).toHaveBeenCalledWith({
    actor,
    mediaId: "media-1",
    request: body,
    requestId: "retry-key",
  });
  expect(
    await app.request(`${origin}/api/v1/media/media-1/issues`, request),
  ).toHaveProperty("status", 404);
  expect(
    await app.request(`${origin}/api/v1/issues/issue-1`, {
      ...request,
      method: "PATCH",
    }),
  ).toHaveProperty("status", 404);
  expect(
    await app.request(`${origin}/api/v1/issues/issue-1`, { headers }),
  ).toHaveProperty("status", 404);
});

test("Support history and capability derive from the session and stay disabled in when Support is unconfigured", async () => {
  const { app, support } = supportFixture();
  const origin = "https://media.example.test";
  const history = `${origin}/api/v1/support/cases`;
  expect(await app.request(history)).toHaveProperty("status", 401);
  const list = await app.request(`${history}?requesterId=someone-else`, {
    headers,
  });
  expect(await list.json()).toEqual({ items: [supportCase] });
  expect(support.history).toHaveBeenCalledWith(actor);
  const detail = await app.request(`${history}/SUP-23`, { headers });
  expect(await detail.json()).toEqual(supportCase);
  expect(support.get).toHaveBeenCalledWith(actor, "SUP-23");
  const snapshot = `${origin}/api/v1/admin/support/diagnostics/fixture`;
  expect(await app.request(snapshot, { headers })).toHaveProperty(
    "status",
    403,
  );
  expect(support.diagnostics).not.toHaveBeenCalled();
  const owner = setupApp("owner", support);
  expect(await owner.request(snapshot, { headers })).toHaveProperty(
    "status",
    404,
  );
  expect(support.diagnostics).toHaveBeenCalledWith(
    expect.objectContaining({ role: "owner" }),
    "fixture",
  );
  const activeProfile = await app.request(`${origin}/api/v1/me`, { headers });
  expect(await activeProfile.json()).toMatchObject({ issueWriter: "support" });
  const unconfigured = setupApp("member");
  expect(await unconfigured.request(history, { headers })).toHaveProperty(
    "status",
    404,
  );
  const retiredReport = await unconfigured.request(
    `${origin}/api/v1/media/media-1/issues`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        category: "subtitles",
        description: "Captions are delayed.",
      }),
    },
  );
  expect(retiredReport.status).toBe(404);
  const unconfiguredProfile = await unconfigured.request(
    `${origin}/api/v1/me`,
    {
      headers,
    },
  );
  expect(await unconfiguredProfile.json()).not.toHaveProperty("issueWriter");
});
