import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createTRPCClient, routerType, httpLink } from "@trpc/client";
import { expect, test } from "vitest";
import { z } from "zod";
import type { AppRouter } from "./server/router.ts";
import { type CreateHandlerOptions, createHandler } from "./server.ts";
import { createTestLedger } from "./server/testing/ledger.ts";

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

function createTestHandler(options: Omit<CreateHandlerOptions, "store"> = {}) {
  return createHandler({ ...options, store: createTestLedger().store });
}

test("reports liveness, readiness, and Prometheus metrics", async () => {
  const { handle } = createTestHandler();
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
  const { handle } = createTestHandler({
    clientRoot: "/nonexistent-client-dir",
  });
  const response = await handle(new Request("http://localhost/unknown-route"));
  expect(response.status).toBe(404);
});

test("serves the app at every page address, and nowhere else", async () => {
  const clientRoot = await mkdtemp(path.join(tmpdir(), "finance-client-"));
  try {
    await Bun.write(path.join(clientRoot, "index.html"), "<title>app</title>");
    const { handle } = createTestHandler({ clientRoot });
    const statusOf = async (url: string) => {
      const response = await handle(new Request(`http://localhost${url}`));
      return response.status;
    };
    for (const url of [
      "/",
      "/month/2030-04?category=Groceries",
      "/review",
      "/trends",
      "/investments",
      "/bills",
      "/accounts",
      "/benefits",
      "/benefits?year=2030&owner=card&benefit=books",
      "/transactions?search=shop",
      "/rules",
    ]) {
      expect(await statusOf(url), url).toBe(200);
    }
    for (const url of ["/budgets", "/month", "/month/april", "/review/1"]) {
      expect(await statusOf(url), url).toBe(404);
    }
  } finally {
    await rm(clientRoot, { recursive: true });
  }
});

test("tRPC reads and edits the ledger end to end", async () => {
  const l = createTestLedger();
  const bank = await l.account("Bank", "checking", 90_000n);
  await l.balance(bank, "2030-03-31", 100_000n);
  await l.category("Groceries");
  const id = await l.tx({
    accountId: bank,
    date: "2030-04-05",
    amountCents: -10_000n,
    needsReview: true,
  });
  const { handle } = createHandler({ store: l.store });
  const client = createTestTrpcClient(handle);

  const { months } = await client.months.list.query();
  expect(months.map((month) => month.netWorth)).toEqual([1000, 900]);
  const april = await client.months.get.query({ month: "2030-04" });
  expect(april.bridge).toMatchObject({ start: 1000, end: 900, change: -100 });
  await expect(client.months.get.query({ month: "2020-01" })).rejects.toThrow(
    "no history",
  );

  expect(await client.review.count.query()).toBe(1);
  const filed = await client.transactions.setCategory.mutate({
    id,
    category: "Groceries",
  });
  expect(await client.review.count.query()).toBe(0);
  if (filed.undoId === null) throw new Error("Expected an undo");
  await client.transactions.undo.mutate({ undoId: filed.undoId });
  expect(await client.review.count.query()).toBe(1);

  const hints = await client.rules.saveHints.mutate({ hintsText: "# new\n" });
  expect(hints.hintsText).toBe("# new\n");
  const sources = await client.sources.list.query();
  expect(sources.map((s) => s.status)).toEqual(["stale", "stale", "stale"]);
  const accounts = await client.accounts.all.query();
  expect(accounts.map((row) => row.name)).toEqual(["Bank"]);
});

const WalletFeedResponseSchema = z.object({
  accepted: z.boolean(),
  transactionId: z.string(),
});

test("WalletFeed HMAC webhook validates signature and ingests transaction", async () => {
  const secret = "test-walletfeed-hmac-secret";
  const { handle, store } = createTestHandler({ walletFeedSecret: secret });
  const payload = JSON.stringify({
    id: "evt-9001",
    merchant: "Example Coffee",
    amount: -7.5,
    accountId: "Example Card",
    category: "Dining & Coffee",
    occurredAt: "2026-12-26T18:00:00.000Z",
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
  const listed = await store.transactions.get(body.transactionId);
  expect(listed).toMatchObject({ merchant: "Example Coffee", amount: -7.5 });
});
