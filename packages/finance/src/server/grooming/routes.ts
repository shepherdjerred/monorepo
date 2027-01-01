/** Internal routes the daily Temporal run calls to groom the ledger. */

import type { LlmCategorizerRun } from "@shepherdjerred/finance/enrichment/llm/categorizer.ts";
import type { ModelSpend } from "@shepherdjerred/finance/enrichment/llm/run-limits.ts";
import type { PrismaFinanceStore } from "@shepherdjerred/finance/server/prisma-store.ts";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Counter } from "prom-client";
import { z } from "zod";
import { runGroomingBatch } from "./run.ts";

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

const GroomingRequestSchema = z.object({
  /** What earlier batches of the same run used. */
  spent: z
    .object({
      calls: z.number().int().nonnegative(),
      costUsd: z.number().nonnegative(),
    })
    .optional(),
});

export type GroomingRoutesDeps = {
  readonly store: PrismaFinanceStore;
  readonly requestsTotal: Counter<"path" | "status">;
  /** Starts a model run; absent when the gateway key is not configured. */
  readonly startModelRun?:
    | ((spent: ModelSpend | undefined) => Promise<LlmCategorizerRun>)
    | undefined;
};

export function registerGroomingRoutes(
  app: Hono,
  deps: GroomingRoutesDeps,
): void {
  const { store, requestsTotal } = deps;

  const respond = (
    c: Context,
    path: string,
    status: 200 | 400,
    body: object,
  ) => {
    requestsTotal.inc({ path, status: String(status) });
    return c.json(body, status);
  };

  async function ingestMailbox(c: Context) {
    const path = "/internal/mailbox/ingest";
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return respond(c, path, 400, {
        error: "Validation failed",
        issues: [{ message: "Invalid JSON payload" }],
      });
    }
    const body = MailboxIngestRequestSchema.safeParse(rawBody);
    if (!body.success) {
      return respond(c, path, 400, {
        error: "Validation failed",
        issues: body.error.issues,
      });
    }
    const ingestedCount = await store.grooming.saveEmails(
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
    (c) => ingestMailbox(c),
  );

  app.get("/internal/mailbox/cursor", async (c) => {
    const cursor = await store.getMailboxCursor();
    return respond(c, "/internal/mailbox/cursor", 200, { cursor });
  });

  app.post("/internal/enrichment/daily", async (c) => {
    const path = "/internal/enrichment/daily";
    const body = GroomingRequestSchema.safeParse(
      await c.req.json().catch(() => ({})),
    );
    if (!body.success) {
      return respond(c, path, 400, {
        error: "Validation failed",
        issues: body.error.issues,
      });
    }
    // Temporal carries forward the model call count between batches. Scan
    // historical spending once, before asking the model about any leftovers.
    if ((body.data.spent?.calls ?? 0) === 0) await store.corrections.apply();
    const result = await runGroomingBatch(
      store.grooming,
      await deps.startModelRun?.(body.data.spent),
    );
    if (
      !result.alreadyRunning &&
      (result.remaining === 0 || result.model.stopped)
    ) {
      const routine = await store.transactions.routine();
      if (routine.length > 0) await store.edits.acceptUsual(routine, true);
    }
    return respond(c, path, 200, {
      enrichedAt: new Date().toISOString(),
      ...result,
    });
  });
}
