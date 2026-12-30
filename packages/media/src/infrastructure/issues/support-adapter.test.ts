import { expect, test } from "vitest";
import { z } from "zod";
import {
  AdapterCaseSchema,
  InboundSchema,
  RequesterHistorySchema,
  type RequesterCase,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { MediaActor } from "#application/auth.ts";
import { createMediaSupportAdapter } from "./support-adapter.ts";

const member = {
  id: "media-member-7",
  plexAccountId: "plex-only-value",
  displayName: "Family member",
  role: "member",
  restricted: false,
  version: 1,
} satisfies MediaActor;

const BatchInputSchema = z.object({
  "0": z.unknown(),
});

const requesterCase = {
  id: "SUP-23",
  state: "waiting-on-customer",
  title: "Subtitles · Demo title",
  createdAt: "2026-12-28T02:00:00.000Z",
  updatedAt: "2026-12-28T02:01:00.000Z",
  messages: [
    {
      id: "reply-2",
      kind: "reply",
      body: "I replaced the English subtitles.",
      author: "Operator",
      createdAt: "2026-12-28T02:01:00.000Z",
    },
  ],
} satisfies RequesterCase;

async function batchInput(input: string | URL | Request, init?: RequestInit) {
  const request = new Request(input, init);
  const encoded = new URL(request.url).searchParams.get("input");
  const data: unknown =
    request.method === "GET"
      ? JSON.parse(encoded ?? "{}")
      : await request.json();
  return { request, body: BatchInputSchema.parse(data)["0"] };
}

test("sends a verified reporter, stable retry key, and an opaque diagnostics link", async () => {
  const writes: unknown[] = [];
  const adapter = createMediaSupportAdapter({
    url: "http://support.example",
    token: "test-credential",
    environment: "beta",
    async fetch(input, init) {
      const { request, body } = await batchInput(input, init);
      expect(new URL(request.url).pathname).toBe("/trpc/adapters.ingest");
      expect(request.method).toBe("POST");
      expect(request.headers.get("Authorization")).toBe(
        "Bearer test-credential",
      );
      writes.push(InboundSchema.parse(body));
      return Response.json([
        { result: { data: { id: "SUP-23", revision: 1 } } },
      ]);
    },
  });
  const report = {
    actor: member,
    target: {
      mediaId: "catalog-title-7",
      title: "Demo title",
      seasonNumber: 1,
      episodeNumber: 2,
      path: "/server/private-file",
    },
    request: {
      category: "subtitles",
      description: "English captions are delayed.",
      episodeNumber: 3,
    },
    requestId: "form-attempt-7",
    diagnosticRef:
      "https://media.example.test/api/v1/admin/support/diagnostics/fixture",
  } as const;
  const payload = adapter.prepareReport(report);
  expect(await adapter.ingest(payload)).toEqual({ id: "SUP-23", revision: 1 });
  expect(await adapter.ingest(payload)).toEqual({ id: "SUP-23", revision: 1 });
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[0]).toEqual({
    product: "media",
    channel: "media",
    environment: "beta",
    requesterId: member.id,
    requester: member.displayName,
    title: "Subtitles · Demo title",
    kind: "bug",
    body: report.request.description,
    eventId: '["media-member-7","form-attempt-7"]',
    conversationId: '["media-member-7","form-attempt-7"]',
    context: {
      mediaId: "catalog-title-7",
      title: "Demo title",
      episode: "Season 1, episode 3",
      category: "Subtitles",
      diagnosticRef: report.diagnosticRef,
    },
  });
});

test("gets replies through Support with Media's authenticated requester scope", async () => {
  const historyInput = {
    product: "media",
    channel: "media",
    environment: "prod",
    requesterId: member.id,
  };
  const adapter = createMediaSupportAdapter({
    url: "http://support.example",
    token: "test-credential",
    environment: "prod",
    async fetch(input, init) {
      const { request, body } = await batchInput(input, init);
      if (new URL(request.url).pathname === "/trpc/adapters.history") {
        expect(RequesterHistorySchema.parse(body)).toEqual(historyInput);
        return Response.json([{ result: { data: [requesterCase] } }]);
      }
      expect(new URL(request.url).pathname).toBe("/trpc/adapters.get");
      expect(AdapterCaseSchema.parse(body)).toEqual({
        ...historyInput,
        id: "SUP-23",
      });
      return Response.json([{ result: { data: requesterCase } }]);
    },
  });
  await expect(adapter.history(member)).resolves.toEqual([requesterCase]);
  await expect(adapter.get(member, "SUP-23")).resolves.toEqual(requesterCase);
  await expect(adapter.get(member, "legacy-foreign-id")).rejects.toMatchObject({
    status: 404,
  });
});

test("distinguishes a missing case from an outage without exposing server details", async () => {
  const adapter = createMediaSupportAdapter({
    url: "http://support.example",
    token: "test-credential",
    environment: "prod",
    async fetch(input, init) {
      const { body } = await batchInput(input, init);
      if (AdapterCaseSchema.parse(body).id === "SUP-23") {
        return Response.json(
          [
            {
              error: {
                code: -32_004,
                message: "Internal error detail",
                data: { code: "NOT_FOUND" },
              },
            },
          ],
          { status: 404 },
        );
      }
      throw new Error("HTTP transport detail");
    },
  });
  await expect(adapter.get(member, "SUP-23")).rejects.toMatchObject({
    message: "Support case not found",
    status: 404,
  });
  await expect(adapter.get(member, "SUP-24")).rejects.toMatchObject({
    message: "Support could not confirm the request. Try again.",
    status: 503,
  });
});

test("rejects a successful Support response with an invalid requester case", async () => {
  const adapter = createMediaSupportAdapter({
    url: "http://support.example",
    token: "test-credential",
    environment: "prod",
    fetch: async () =>
      Response.json([
        { result: { data: { ...requesterCase, id: "invalid" } } },
      ]),
  });

  await expect(adapter.get(member, "SUP-23")).rejects.toMatchObject({
    message: "Support could not confirm the request. Try again.",
    status: 503,
  });
});
