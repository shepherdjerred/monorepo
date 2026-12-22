import { expect, test, vi } from "vitest";
import { MediaError } from "#application/errors.ts";
import { createMediaApp } from "#server/app.ts";
import { actor, fixture, headers } from "#server/http.test-support.ts";
import type { SubtitleReplacementPort } from "./subtitle-replace-routes.ts";

function replaceApp() {
  const { dependencies } = fixture();
  const assetId = crypto.randomUUID();
  const operationId = crypto.randomUUID();
  const replaceSubtitle = vi.fn<SubtitleReplacementPort["replaceSubtitle"]>(
    (_actor, mediaId, input) =>
      Promise.resolve({
        ok: true as const,
        mediaId,
        assetId,
        language: input.language,
        forced: input.forced,
        supersededCount: 1,
        operationId,
        enqueued: true as const,
      }),
  );
  const afterWrite = vi.fn(() => Promise.resolve());
  dependencies.subtitleReplace = { replaceSubtitle };
  dependencies.afterWrite = afterWrite;
  return {
    app: createMediaApp(dependencies),
    replaceSubtitle,
    afterWrite,
    assetId,
    operationId,
  };
}

test("POST /api/v1/media/:id/subtitles/replace requires authentication", async () => {
  const { app, replaceSubtitle } = replaceApp();
  const response = await app.request(
    `/api/v1/media/${crypto.randomUUID()}/subtitles/replace`,
    {
      method: "POST",
      headers: {
        Origin: "https://media.example.test",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ language: "en" }),
    },
  );
  expect(response.status).toBe(401);
  expect(replaceSubtitle).not.toHaveBeenCalled();
});

test("POST /api/v1/media/:id/subtitles/replace rejects invalid media id or payload", async () => {
  const { app, replaceSubtitle } = replaceApp();
  const badId = await app.request(
    "/api/v1/media/not-a-uuid/subtitles/replace",
    {
      method: "POST",
      headers,
      body: JSON.stringify({ language: "en" }),
    },
  );
  expect(badId.status).toBe(400);

  const badBody = await app.request(
    `/api/v1/media/${crypto.randomUUID()}/subtitles/replace`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ language: "en", unexpected: true }),
    },
  );
  expect(badBody.status).toBe(400);
  expect(replaceSubtitle).not.toHaveBeenCalled();
});

test("POST /api/v1/media/:id/subtitles/replace enqueues replacement and returns 202", async () => {
  const { app, replaceSubtitle, afterWrite, assetId, operationId } =
    replaceApp();
  const mediaId = crypto.randomUUID();
  const key = crypto.randomUUID();
  const response = await app.request(
    `/api/v1/media/${mediaId}/subtitles/replace`,
    {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": key },
      body: JSON.stringify({
        language: "en",
        forced: true,
        provider: "opensubtitles",
        candidateId: "sub-42",
        reason: "out of sync",
      }),
    },
  );
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({
    ok: true,
    mediaId,
    assetId,
    language: "en",
    forced: true,
    supersededCount: 1,
    operationId,
    enqueued: true,
  });
  expect(replaceSubtitle).toHaveBeenCalledWith(
    actor,
    mediaId,
    {
      language: "en",
      forced: true,
      provider: "opensubtitles",
      candidateId: "sub-42",
      reason: "out of sync",
    },
    key,
  );
  expect(afterWrite).toHaveBeenCalledTimes(1);
});

test("POST /api/v1/media/:id/subtitles/replace defaults forced=false and surfaces typed errors", async () => {
  const { app, replaceSubtitle } = replaceApp();
  const mediaId = crypto.randomUUID();
  const { "Idempotency-Key": _omit, ...headersWithoutKey } = headers;
  const ok = await app.request(`/api/v1/media/${mediaId}/subtitles/replace`, {
    method: "POST",
    headers: headersWithoutKey,
    body: JSON.stringify({ language: "zh-Hans" }),
  });
  expect(ok.status).toBe(202);
  expect(replaceSubtitle).toHaveBeenLastCalledWith(
    actor,
    mediaId,
    { language: "zh-Hans", forced: false },
    undefined,
  );

  replaceSubtitle.mockRejectedValueOnce(
    new MediaError("forbidden", "Owner access is required", 403),
  );
  const denied = await app.request(
    `/api/v1/media/${mediaId}/subtitles/replace`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ language: "en" }),
    },
  );
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({
    error: { code: "forbidden" },
  });
});
