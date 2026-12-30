import { createTRPCClient, routerType, httpLink } from "@trpc/client";
import { expect, test } from "vitest";
import { z } from "zod";
import type { AppRouter } from "./server/router.ts";
import { createHandler } from "./server.ts";

function createTestTrpcClient(handle: (request: Request) => Promise<Response>) {
  return createTRPCClient({
    router: routerType<AppRouter>(),
    links: [
      httpLink({
        url: "http://localhost/trpc",
        fetch: (input, init) => {
          const reqInit: RequestInit = {};
          if (init?.method !== undefined) reqInit.method = init.method;
          if (init?.headers !== undefined) reqInit.headers = init.headers;
          if (typeof init?.body === "string") reqInit.body = init.body;
          return handle(new Request(input, reqInit));
        },
      }),
    ],
  });
}

test("reports liveness, readiness, and Prometheus metrics", async () => {
  const { handle } = createHandler();
  const health = await handle(new Request("http://localhost/healthz"));
  expect(health.status).toBe(200);
  expect(await health.text()).toBe("ok");

  const ready = await handle(new Request("http://localhost/readyz"));
  expect(ready.status).toBe(200);

  const metrics = await handle(new Request("http://localhost/metrics"));
  expect(metrics.status).toBe(200);
  expect(await metrics.text()).toContain("http_requests_total");
});

test("answers 404 elsewhere", async () => {
  const { handle } = createHandler({
    clientRoot: "/nonexistent-client-dir",
  });
  const response = await handle(new Request("http://localhost/unknown-route"));
  expect(response.status).toBe(404);
});

test("tRPC overview and accounts reconcile 29 accounts to $486,420 with 9 rescued gaps", async () => {
  const { handle } = createHandler();
  const client = createTestTrpcClient(handle);

  const overview = await client.overview.get.query();
  expect(overview.netWorth).toBe(486_420);
  expect(overview.totalAccounts).toBe(29);
  expect(overview.rescuedAccounts).toBe(9);
  expect(overview.months).toHaveLength(12);
  expect(overview.pendingReviewCount).toBe(4);

  const allAccounts = await client.accounts.list.query({});
  expect(allAccounts.accounts).toHaveLength(29);
  expect(allAccounts.totalNetWorth).toBe(486_420);
  expect(allAccounts.totalAssets).toBe(526_140);
  expect(allAccounts.totalDebt).toBe(39_720);

  const rescued = await client.accounts.list.query({ rescuedOnly: true });
  expect(rescued.accounts).toHaveLength(9);
});

test("tRPC transactions support approve, undo, split save, and bulk high-confidence approval", async () => {
  const { handle } = createHandler();
  const client = createTestTrpcClient(handle);

  const approved = await client.transactions.approve.mutate({ id: "TX-8841" });
  expect(approved.transaction.status).toBe("approved");
  expect(approved.nextPendingId).toBe("TX-8836");

  const undone = await client.transactions.undo.mutate();
  expect(undone.revertedIds).toEqual(["TX-8841"]);
  const afterUndo = await client.transactions.list.query({ status: "review" });
  expect(afterUndo.pendingReviewCount).toBe(4);

  const saved = await client.transactions.saveSplits.mutate({
    id: "TX-8841",
    splits: [
      {
        id: "s1",
        item: "KS Organic Chicken & Produce",
        sku: "SKU 44810",
        category: "Groceries",
        amount: 80,
      },
      {
        id: "s2",
        item: "Household & Auto",
        sku: "SKU 88214",
        category: "Household Supplies",
        amount: 104.2,
      },
    ],
  });
  expect(saved.transaction.splits).toHaveLength(2);
  expect(saved.transaction.category).toBe("Split (2 items)");

  const bulk = await client.transactions.approveHighConfidence.mutate({
    minConfidence: 0.95,
  });
  expect(bulk.count).toBe(3);
  const remaining = await client.transactions.list.query({ status: "review" });
  expect(remaining.pendingReviewCount).toBe(1);
});

test("tRPC cashflow, budgets, recurring, rules, and sync procedures work end-to-end", async () => {
  const { handle } = createHandler();
  const client = createTestTrpcClient(handle);

  const cfFy = await client.cashflow.get.query({ period: "fy" });
  expect(cfFy.incomeTotal).toBe(188_880);
  expect(cfFy.netSaved).toBe(118_820);

  const initialBudgets = await client.budgets.get.query();
  expect(initialBudgets.totalSpent).toBe(5420);
  expect(initialBudgets.totalBudget).toBe(5600);

  const updatedBudget = await client.budgets.updateTarget.mutate({
    id: "b-groc",
    budget: 700,
  });
  expect(updatedBudget.category.budget).toBe(700);
  expect(updatedBudget.totalBudget).toBe(5650);

  const recurring = await client.recurring.list.query();
  expect(recurring.priceHikeAlerts).toBe(1);
  expect(recurring.subscriptions.some((s) => s.hike === "+$3/mo")).toBe(true);

  const toggled = await client.rules.toggle.mutate({ id: "r1" });
  expect(toggled.rule.enabled).toBe(false);

  const hints = await client.rules.saveHints.mutate({
    hintsText: "# updated policy\n",
  });
  expect(hints.hintsText).toBe("# updated policy\n");

  const sync = await client.sync.status.query();
  expect(sync.tiers).toHaveLength(4);
  expect(sync.imapProviders).toHaveLength(5);
  expect(sync.syncedCount).toBe(29);
});

const WalletFeedResponseSchema = z.object({
  accepted: z.boolean(),
  transactionId: z.string(),
});

test("WalletFeed HMAC webhook validates signature and ingests transaction", async () => {
  const secret = "test-walletfeed-hmac-secret";
  const { handle } = createHandler({ walletFeedSecret: secret });
  const payload = JSON.stringify({
    id: "evt-9001",
    merchant: "Blue Bottle Coffee Seattle",
    amount: -7.5,
    accountId: "apple-card",
    category: "Dining & Coffee",
    occurredAt: "Dec 26, 2026",
  });

  const badRes = await handle(
    new Request("http://localhost/api/ingest/walletfeed", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walletfeed-signature": "sha256=deadbeef",
      },
      body: payload,
    }),
  );
  expect(badRes.status).toBe(401);

  const sig = new Bun.CryptoHasher("sha256", secret)
    .update(payload)
    .digest("hex");
  const okRes = await handle(
    new Request("http://localhost/api/ingest/walletfeed", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-walletfeed-signature": `sha256=${sig}`,
      },
      body: payload,
    }),
  );
  expect(okRes.status).toBe(202);
  const body = WalletFeedResponseSchema.parse(await okRes.json());
  expect(body.accepted).toBe(true);
  expect(body.transactionId).toBe("WF-evt-9001");
});
