import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import { createWebSupport } from "@shepherdjerred/streambot/web/server/support.ts";
import { MeSchema } from "@shepherdjerred/streambot/web/shared/contracts.ts";
import {
  ReportHistorySchema,
  ReportReceiptSchema,
} from "@shepherdjerred/streambot/web/shared/support.ts";
import { USER, webFixture } from "#web-fixture";

const origin = "http://127.0.0.1:8080";
let close: (() => void) | undefined;
let stop: (() => Promise<void>) | undefined;

afterEach(async () => {
  close?.();
  await stop?.();
  close = undefined;
  stop = undefined;
});

test("only advertises Support when the adapter is configured", async () => {
  const fixture = webFixture();
  close = fixture.close;
  const headers = { cookie: fixture.cookie };
  const me = await fixture.handler(
    new Request(origin + "/api/me", { headers }),
  );
  expect(MeSchema.parse(await me.json()).supportAvailable).toBeUndefined();
  const report = await fixture.handler(
    new Request(origin + "/api/support", { headers }),
  );
  expect(report.status).toBe(404);
});

const ForwardedSchema = z.object({
  product: z.string(),
  environment: z.string(),
  channel: z.string(),
  requesterId: z.string(),
  requester: z.string().optional(),
  eventId: z.string().optional(),
  conversationId: z.string().optional(),
  context: z.record(z.string(), z.string()).optional(),
});
const BatchSchema = z.object({ "0": ForwardedSchema });

test("ties feedback and history to the authenticated identity and bounds forwarded context", async () => {
  const calls: z.output<typeof ForwardedSchema>[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const body: unknown =
        request.method === "POST"
          ? await request.json()
          : JSON.parse(url.searchParams.get("input") ?? "null");
      calls.push(BatchSchema.parse(body)["0"]);
      return Response.json([
        {
          result: {
            data:
              request.method === "POST"
                ? { id: "SUP-42", revision: 1 }
                : [
                    {
                      id: "SUP-42",
                      title: "Audio after seeking",
                      state: "waiting-on-customer",
                      createdAt: "2026-12-28T00:00:00Z",
                      messages: [
                        {
                          id: crypto.randomUUID(),
                          kind: "reply",
                          author: "operator",
                          body: "Try seeking again.",
                          createdAt: "2026-12-28T00:01:00Z",
                        },
                      ],
                    },
                  ],
          },
        },
      ]);
    },
  });
  stop = async () => {
    await server.stop(true);
  };
  const fixture = webFixture(origin, undefined, false, {
    support: createWebSupport({
      url: server.url.href,
      token: "test-only".repeat(4),
    }),
  });
  close = fixture.close;
  const path = origin + "/api/support";
  const me = await fixture.handler(
    new Request(origin + "/api/me", { headers: { cookie: fixture.cookie } }),
  );
  const session = MeSchema.parse(await me.json());
  expect(session.supportAvailable).toBe(true);
  const unauthed = await fixture.handler(new Request(path));
  expect(unauthed.status).toBe(401);

  const draft = {
    requestId: crypto.randomUUID(),
    title: "Audio after seeking",
    body: "The audio stops after I seek backwards.",
    kind: "bug",
    playback: { session: crypto.randomUUID(), position: 94 },
  };
  const post = (value: unknown, csrf: string) =>
    new Request(path, {
      method: "POST",
      headers: {
        origin,
        cookie: fixture.cookie,
        "content-type": "application/json",
        "x-csrf-token": csrf,
      },
      body: JSON.stringify(value),
    });
  const invalidCsrf = await fixture.handler(post(draft, "wrong"));
  const invalidIdentity = await fixture.handler(
    post({ ...draft, requesterId: "someone-else" }, session.csrfToken),
  );
  expect(invalidCsrf.status).toBe(403);
  expect(invalidIdentity.status).toBe(400);
  expect(calls).toHaveLength(0);

  for (let retry = 0; retry <= 1; retry += 1) {
    const response = await fixture.handler(post(draft, session.csrfToken));
    expect(response.status).toBe(201);
    expect(ReportReceiptSchema.parse(await response.json())).toEqual({
      id: "SUP-42",
    });
  }
  const history = await fixture.handler(
    new Request(path + "?requesterId=someone-else", {
      headers: { cookie: fixture.cookie },
    }),
  );
  expect(history.headers.get("cache-control")).toBe("no-store");
  const cases = ReportHistorySchema.parse(await history.json());
  expect(cases[0]?.messages[0]?.body).toBe("Try seeking again.");
  const requesterId = "discord:" + USER;
  expect(calls).toEqual([
    {
      product: "streambot",
      environment: "prod",
      channel: "streambot-web",
      requesterId,
      requester: session.user.username,
      eventId: `streambot:${requesterId}:${draft.requestId}`,
      conversationId: `streambot:${requesterId}:${draft.requestId}`,
      context: { session: draft.playback.session, position: "94s" },
    },
    calls[0],
    {
      product: "streambot",
      environment: "prod",
      channel: "streambot-web",
      requesterId,
    },
  ]);
});
