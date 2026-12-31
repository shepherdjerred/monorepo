/** Internal routes the daily Temporal run calls to groom the ledger. */

import type { LlmCategorizerRun } from "@shepherdjerred/finance/enrichment/llm/categorizer.ts";
import type { FinanceStore } from "@shepherdjerred/finance/server/store.ts";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Counter } from "prom-client";
import { z } from "zod";
import { runGroomingBatch } from "./run.ts";
import type { GroomingStore } from "./types.ts";

const MailboxIngestRequestSchema = z.object({
  previousCursor: z.number().int().nonnegative().optional(),
  nextCursor: z.number().int().nonnegative().optional(),
  events: z.array(
    z.object({
      eventSeq: z.number().int().nonnegative(),
      messageId: z.string().min(1),
      subject: z.string(),
      sender: z.string(),
      receivedAt: z.iso.datetime({ offset: true }),
      financeRelevant: z.boolean(),
      excerptText: z.string().optional(),
      rawBody: z.string().optional(),
    }),
  ),
});

export type GroomingRoutesDeps = {
  readonly store: FinanceStore;
  readonly requestsTotal: Counter<"path" | "status">;
  /** Starts a model run; absent when the gateway key is not configured. */
  readonly startModelRun?: (() => Promise<LlmCategorizerRun>) | undefined;
};

export function registerGroomingRoutes(
  app: Hono,
  deps: GroomingRoutesDeps,
): void {
  const { store, requestsTotal } = deps;

  const respond = (
    c: Context,
    path: string,
    status: 200 | 400 | 503,
    body: object,
  ) => {
    requestsTotal.inc({ path, status: String(status) });
    return c.json(body, status);
  };
  const withoutDatabase = (c: Context, path: string) =>
    respond(c, path, 503, { error: "Grooming needs a database" });

  async function ingestMailbox(c: Context, grooming: GroomingStore) {
    const path = "/internal/mailbox/ingest";
    const body = MailboxIngestRequestSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!body.success) {
      return respond(c, path, 400, {
        error: "Validation failed",
        issues: body.error.issues,
      });
    }
    const ingestedCount = await grooming.saveEmails(
      body.data.events
        .filter((event) => event.financeRelevant)
        .map((event) => ({
          id: event.messageId,
          subject: event.subject,
          fromAddress: event.sender,
          receivedAt: event.receivedAt,
          excerptText: event.excerptText ?? "",
          ...(event.rawBody === undefined ? {} : { rawBody: event.rawBody }),
        })),
    );
    if (body.data.nextCursor !== undefined) {
      await store.setMailboxCursor(body.data.nextCursor);
    }
    return respond(c, path, 200, { ingestedCount });
  }

  app.post(
    "/internal/mailbox/ingest",
    bodyLimit({ maxSize: 8 * 1024 * 1024 }),
    (c) =>
      store.grooming === undefined
        ? withoutDatabase(c, "/internal/mailbox/ingest")
        : ingestMailbox(c, store.grooming),
  );

  app.get("/internal/mailbox/cursor", async (c) => {
    const cursor = await store.getMailboxCursor();
    return respond(c, "/internal/mailbox/cursor", 200, { cursor });
  });

  app.post("/internal/enrichment/daily", async (c) => {
    const path = "/internal/enrichment/daily";
    if (store.grooming === undefined) return withoutDatabase(c, path);
    const result = await runGroomingBatch(
      store.grooming,
      await deps.startModelRun?.(),
    );
    return respond(c, path, 200, {
      enrichedAt: new Date().toISOString(),
      ...result,
    });
  });
}
