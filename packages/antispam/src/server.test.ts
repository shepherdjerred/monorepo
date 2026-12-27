import { expect, test } from "vitest";
import { z } from "zod";
import type { MoveMessageInput } from "./engine/types.ts";
import type { MailboxClientPort } from "./mailbox/client.ts";
import { createApp } from "./server.ts";
import { InMemoryAntispamRepository } from "./store/memory-repository.ts";

function createStubMailbox(moves: MoveMessageInput[] = []): MailboxClientPort {
  return {
    listAccounts: () => Promise.resolve([]),
    listEventsSince: () =>
      Promise.resolve([
        {
          eventSeq: 5n,
          type: "message.arrived",
          accountId: "acct-1",
          messageId: "msg-1",
        },
      ]),
    getMessage: (id) =>
      Promise.resolve(
        id === "msg-1"
          ? {
              id: "msg-1",
              accountId: "acct-1",
              folderPath: "INBOX",
              subject: "Cold pitch",
              fromAddress: "sales@pitch.io",
              toAddresses: ["contact@sjer.red"],
              deliveredTo: "contact@sjer.red",
              receivedAt: "2026-02-01T00:00:00.000Z",
              excerptText: "Quick 15-min call?",
              eventSeq: 5n,
            }
          : null,
      ),
    listMessages: () => Promise.resolve([]),
    moveMessage: (input) => {
      moves.push(input);
      return Promise.resolve({ actionId: "act-1" });
    },
    streamEvents: () => Promise.resolve(),
  };
}

test("reports liveness, readiness, and Prometheus metrics", async () => {
  const server = createApp();
  const health = await server.app.request("/healthz");
  expect(health.status).toBe(200);
  const ready = await server.app.request("/readyz");
  expect(ready.status).toBe(200);
  const metrics = await server.app.request("/metrics");
  expect(metrics.status).toBe(200);
});

test("answers status procedure over tRPC", async () => {
  const input = encodeURIComponent(JSON.stringify({ subject: "ops" }));
  const response = await createApp().app.request(`/trpc/status?input=${input}`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    result: {
      data: {
        service: "antispam",
        title: "Antispam",
        message: "Ready for ops",
      },
    },
  });
});

test("exposes overview, rules, accounts, verdicts, and reconcile tRPC procedures", async () => {
  const repo = new InMemoryAntispamRepository();
  const moves: MoveMessageInput[] = [];
  const server = createApp({
    repository: repo,
    mailbox: createStubMailbox(moves),
    classifyWithModel: () =>
      Promise.resolve({
        verdict: "llm_cold_outreach",
        confidence: 0.94,
        category: "cold_sales",
        reason: "Cold sales outreach",
        pitchIndicators: ["15-min call"],
        isSolicited: false,
        senderIntent: "sales_pitch",
      }),
  });

  // Trigger reconcile via internal HTTP endpoint
  const reconcileRes = await server.app.request("/internal/reconcile", {
    method: "POST",
  });
  expect(reconcileRes.status).toBe(200);
  expect(await reconcileRes.json()).toEqual({
    processed: 1,
    lastEventSeq: "5",
    verdictsCreated: 1,
    feedbackRecorded: 0,
  });

  // Query overview over tRPC
  const overviewRes = await server.app.request("/trpc/overview");
  expect(overviewRes.status).toBe(200);
  const overviewJson = z
    .object({
      result: z.object({
        data: z.object({
          totalVerdicts: z.number(),
          cursorEventSeq: z.string(),
        }),
      }),
    })
    .parse(await overviewRes.json());
  expect(overviewJson.result.data.totalVerdicts).toBe(1);
  expect(overviewJson.result.data.cursorEventSeq).toBe("5");

  // Query verdicts.list
  const listRes = await server.app.request("/trpc/verdicts.list");
  expect(listRes.status).toBe(200);
  const listJson = z
    .object({
      result: z.object({
        data: z.array(z.object({ id: z.string(), verdict: z.string() })),
      }),
    })
    .parse(await listRes.json());
  expect(listJson.result.data).toHaveLength(1);
  const verdictId = listJson.result.data[0]?.id ?? "";

  // Rescue and allow via tRPC mutation
  const rescueRes = await server.app.request("/trpc/verdicts.rescueAndAllow", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: verdictId, allowScope: "sender" }),
  });
  expect(rescueRes.status).toBe(200);
  expect(moves).toHaveLength(1);
  expect(moves[0]?.targetFolder).toBe("INBOX");

  // Internal maintenance & backfill endpoints
  const maintRes = await server.app.request("/internal/maintenance", {
    method: "POST",
  });
  expect(maintRes.status).toBe(200);

  const backfillRes = await server.app.request("/internal/backfill", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accountId: "acct-1", limit: 10 }),
  });
  expect(backfillRes.status).toBe(200);
  expect(await backfillRes.json()).toEqual({
    scanned: 0,
    classified: 0,
    skipped: 0,
  });
});

test("answers 404 for unknown API routes", async () => {
  const response = await createApp().app.request("/api/missing");
  expect(response.status).toBe(404);
});
