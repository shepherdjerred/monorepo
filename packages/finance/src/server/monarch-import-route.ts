import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Counter } from "prom-client";
import { z } from "zod";
import type { PrismaFinanceStore } from "./prisma-store.ts";

const MonarchImportRequestSchema = z.object({
  transactionsCsv: z.string().min(1),
  balancesCsv: z.string().optional(),
});

export type RegisterMonarchImportRouteDeps = {
  readonly store: PrismaFinanceStore;
  readonly requestsTotal: Counter<"path" | "status">;
};

export function registerMonarchImportRoute(
  app: Hono,
  deps: RegisterMonarchImportRouteDeps,
): void {
  const { store, requestsTotal } = deps;

  app.post(
    "/api/import/monarch",
    bodyLimit({ maxSize: 25 * 1024 * 1024 }),
    async (c) => {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(await c.req.text());
      } catch {
        requestsTotal.inc({ path: "/api/import/monarch", status: "400" });
        return c.json({ error: "Invalid JSON payload" }, 400);
      }
      const parsedBody = MonarchImportRequestSchema.safeParse(parsedJson);
      if (!parsedBody.success) {
        requestsTotal.inc({ path: "/api/import/monarch", status: "400" });
        return c.json(
          { error: "Validation failed", issues: parsedBody.error.issues },
          400,
        );
      }

      try {
        const summary = await store.importMonarchData(
          parsedBody.data.transactionsCsv,
          parsedBody.data.balancesCsv,
        );
        requestsTotal.inc({ path: "/api/import/monarch", status: "200" });
        return c.json(
          {
            importedTransactions: summary.transactionsInserted,
            importedBalances: summary.balanceSnapshotsUpserted,
            skippedDuplicates: summary.transactionsSkipped,
            accountsUpserted: summary.accountsUpserted,
            categoriesUpserted: summary.categoriesUpserted,
            errors: summary.errors,
            status: summary.errors.length === 0 ? "ok" : "partial",
          },
          200,
        );
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : "Monarch import failed";
        requestsTotal.inc({ path: "/api/import/monarch", status: "400" });
        return c.json({ error: message }, 400);
      }
    },
  );
}
