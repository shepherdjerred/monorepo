import { describe, expect, test, vi } from "vitest";
import { MediaError } from "#application/errors.ts";
import { createMediaApp } from "#server/app.ts";
import { actor, fixture, headers } from "#server/http.test-support.ts";
import { MediaIssueDetailSchema } from "#shared/issues/contract.ts";
import type { MediaIssuesPort } from "./issue-routes.ts";

function issueSummary(id = "issue-1") {
  return {
    id,
    mediaId: "media-1",
    mediaTitle: "Dune: Part Two",
    mediaKind: "movie" as const,
    mediaYear: 2024,
    rootMediaId: "media-1",
    rootTitle: "Dune: Part Two",
    reporter: { id: actor.id, displayName: actor.displayName },
    category: "quality" as const,
    state: "open" as const,
    seasonNumber: null,
    episodeNumber: null,
    description: "Compression artifacts throughout dark scenes.",
    ownerNote: null,
    resolutionSummary: null,
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
    resolvedAt: null,
    eventCount: 1,
  };
}

function issueDetail(id = "issue-1") {
  return {
    ...issueSummary(id),
    events: [
      {
        id: "evt-1",
        issueId: id,
        kind: "created" as const,
        fromState: null,
        toState: "open" as const,
        note: "Compression artifacts throughout dark scenes.",
        metadata: null,
        createdAt: "2026-12-21T00:00:00.000Z",
        actor: {
          id: actor.id,
          displayName: actor.displayName,
          role: actor.role,
        },
      },
    ],
    snapshot: null,
  };
}

function setupApp(
  role: "member" | "owner",
  overrides?: Partial<MediaIssuesPort>,
) {
  const { dependencies } = fixture();
  const currentActor = { ...actor, role };
  dependencies.auth.authenticate = (token) =>
    token === "session-token"
      ? Promise.resolve({ actor: currentActor, csrfHash: "csrf-hash" })
      : Promise.reject(new MediaError("unauthenticated", "Sign in", 401));

  const port: MediaIssuesPort = {
    createIssue: vi.fn(() => Promise.resolve(issueSummary())),
    listIssues: vi.fn(() => Promise.resolve({ items: [issueSummary()] })),
    getIssue: vi.fn(() => Promise.resolve(issueDetail())),
    updateIssue: vi.fn(() =>
      Promise.resolve({ ...issueDetail(), state: "acknowledged" as const }),
    ),
    ...overrides,
  };
  dependencies.issues = port;
  return { app: createMediaApp(dependencies), port };
}

describe("issue HTTP routes", () => {
  test("POST /api/v1/media/:id/issues validates payload and returns 201 for members", async () => {
    const { app, port } = setupApp("member");

    const ok = await app.request(
      "https://media.example.test/api/v1/media/media-1/issues",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          category: "subtitles",
          description: "English subtitles are out of sync by two seconds.",
          seasonNumber: 1,
          episodeNumber: 3,
        }),
      },
    );
    expect(ok.status).toBe(201);
    expect(port.createIssue).toHaveBeenCalledWith(
      expect.objectContaining({ role: "member" }),
      "media-1",
      {
        category: "subtitles",
        description: "English subtitles are out of sync by two seconds.",
        seasonNumber: 1,
        episodeNumber: 3,
      },
    );

    const tooShort = await app.request(
      "https://media.example.test/api/v1/media/media-1/issues",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ category: "quality", description: "bad" }),
      },
    );
    expect(tooShort.status).toBe(400);

    const invalidCategory = await app.request(
      "https://media.example.test/api/v1/media/media-1/issues",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          category: "unknown_category",
          description: "Something broke here.",
        }),
      },
    );
    expect(invalidCategory.status).toBe(400);
  });

  test("GET /api/v1/issues parses query filters and propagates 403 for member scope=all", async () => {
    const { app, port } = setupApp("member", {
      listIssues: vi.fn((current, query) => {
        if (query.scope === "all" && current.role !== "owner") {
          return Promise.reject(
            new MediaError("forbidden", "Owner access required", 403),
          );
        }
        return Promise.resolve({ items: [issueSummary()] });
      }),
    });

    const filtered = await app.request(
      "https://media.example.test/api/v1/issues?state=active&category=quality&scope=mine",
      { headers: { Cookie: headers.Cookie } },
    );
    expect(filtered.status).toBe(200);
    expect(port.listIssues).toHaveBeenCalledWith(
      expect.objectContaining({ role: "member" }),
      { state: "active", category: "quality", scope: "mine" },
    );

    const forbidden = await app.request(
      "https://media.example.test/api/v1/issues?scope=all",
      { headers: { Cookie: headers.Cookie } },
    );
    expect(forbidden.status).toBe(403);

    const badState = await app.request(
      "https://media.example.test/api/v1/issues?state=bogus",
      { headers: { Cookie: headers.Cookie } },
    );
    expect(badState.status).toBe(400);
  });

  test("GET /api/v1/issues/:id requires authentication and returns detail", async () => {
    const { app } = setupApp("owner");

    const unauth = await app.request(
      "https://media.example.test/api/v1/issues/issue-1",
    );
    expect(unauth.status).toBe(401);

    const ok = await app.request(
      "https://media.example.test/api/v1/issues/issue-1",
      { headers: { Cookie: headers.Cookie } },
    );
    expect(ok.status).toBe(200);
    const body = MediaIssueDetailSchema.parse(await ok.json());
    expect(body.id).toBe("issue-1");
    expect(body.events).toHaveLength(1);
  });

  test("PATCH /api/v1/issues/:id enforces CSRF, validates body, and returns 409 on illegal transition", async () => {
    const { app, port } = setupApp("owner", {
      updateIssue: vi.fn((_actor, _id, input) => {
        if (input.state === "triaging") {
          return Promise.reject(
            new MediaError(
              "invalid_issue_transition",
              'Cannot transition issue from "resolved" to "triaging"',
              409,
            ),
          );
        }
        return Promise.resolve({
          ...issueDetail(),
          state: "acknowledged" as const,
        });
      }),
    });

    const noCsrf = await app.request(
      "https://media.example.test/api/v1/issues/issue-1",
      {
        method: "PATCH",
        headers: {
          Origin: headers.Origin,
          Cookie: headers.Cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ state: "acknowledged" }),
      },
    );
    expect(noCsrf.status).toBe(403);

    const emptyBody = await app.request(
      "https://media.example.test/api/v1/issues/issue-1",
      { method: "PATCH", headers, body: JSON.stringify({}) },
    );
    expect(emptyBody.status).toBe(400);

    const ok = await app.request(
      "https://media.example.test/api/v1/issues/issue-1",
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          state: "acknowledged",
          note: "Checking this release now.",
        }),
      },
    );
    expect(ok.status).toBe(200);
    expect(port.updateIssue).toHaveBeenCalledWith(
      expect.objectContaining({ role: "owner" }),
      "issue-1",
      { state: "acknowledged", note: "Checking this release now." },
    );

    const conflict = await app.request(
      "https://media.example.test/api/v1/issues/issue-1",
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ state: "triaging" }),
      },
    );
    expect(conflict.status).toBe(409);
  });
});
