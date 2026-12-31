import { VIRTUAL_KEYS_DESIRED_STATE } from "@shepherdjerred/llm-policy";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { categorizeTransaction } from "@shepherdjerred/finance/enrichment/categorizer.ts";
import type {
  CategoryOption,
  EnrichmentTransactionInput,
  LlmCategorizerInput,
} from "@shepherdjerred/finance/enrichment/types.ts";
import {
  createLlmCategorizerRun,
  type LlmCategorizerRunOptions,
} from "./categorizer.ts";
import { CLASSIFY_MODEL, VERIFY_MODEL, RESEARCH_MODEL } from "./model-calls.ts";

const CATEGORIES: readonly CategoryOption[] = [
  { id: "cat-pets", name: "Pets", type: "expense" },
  { id: "cat-software", name: "Software", type: "expense" },
  { id: "cat-pay", name: "Income", type: "income" },
  { id: "cat-card", name: "Credit Card Payment", type: "transfer" },
  { id: "cat-none", name: "Uncategorized", type: "expense" },
];

const RequestSchema = z.object({
  model: z.string(),
  tools: z.array(z.object({ type: z.string() })).optional(),
  text: z.object({ format: z.unknown() }).optional(),
});
type ModelRequest = z.infer<typeof RequestSchema> & { readonly body: string };
type Reply = (request: ModelRequest, index: number) => Response;

function reply(text: string, output: readonly unknown[] = []): Response {
  return Response.json({
    id: "resp_test",
    object: "response",
    model: "test",
    status: "completed",
    output: [
      ...output,
      {
        type: "message",
        id: "msg_test",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 1000,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 100,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 1100,
    },
  });
}

function answer(category: string, confidence: number): Response {
  return reply(
    JSON.stringify({
      category,
      confidence,
      merchant: "Example Kennels",
      reasoning: `Looks like ${category}.`,
    }),
  );
}

function searched(text: string): Response {
  return reply(text, [
    {
      type: "web_search_call",
      id: "ws_test",
      status: "completed",
      action: { type: "search", query: "example" },
    },
  ]);
}

const LIMITS = {
  maxConcurrency: 2,
  maxCallsPerRun: 50,
  maxCostUsdPerRun: 1,
  largeAmountCents: 50_000,
  callTimeoutMs: 5000,
  startWindowMs: 5000,
  batchTimeoutMs: 5000,
};

function startRun(
  respond: Reply,
  limits: Partial<LlmCategorizerRunOptions["limits"]> = {},
  options: Pick<LlmCategorizerRunOptions, "spent" | "now"> = {},
) {
  const requests: ModelRequest[] = [];
  const run = createLlmCategorizerRun({
    credentials: {
      gateway: { url: "http://llm-gateway.test", apiKey: "test-key" },
    },
    ...options,
    limits: { ...LIMITS, ...limits },
    fetch: (_, init) => {
      if (typeof init?.body !== "string") throw new TypeError("expected JSON");
      const request = {
        ...RequestSchema.parse(JSON.parse(init.body)),
        body: init.body,
      };
      requests.push(request);
      return Promise.resolve(respond(request, requests.length - 1));
    },
  });
  return { run, requests };
}

function transaction(
  overrides: Partial<EnrichmentTransactionInput> = {},
): EnrichmentTransactionInput {
  return {
    id: "tx-1",
    date: "2026-05-01",
    amountCents: -4200n,
    merchant: "EXAMPLE KENNELS",
    accountName: "Example Card",
    status: "review",
    ...overrides,
  };
}

function input(
  overrides: Partial<EnrichmentTransactionInput> = {},
): LlmCategorizerInput {
  return {
    transaction: transaction(overrides),
    candidateCategories: CATEGORIES,
  };
}

const isResearch = (request: ModelRequest) => request.tools !== undefined;

describe("passes", () => {
  it("accepts a clear, small result after one cheap call", async () => {
    const { run, requests } = startRun(() => answer("Pets", 0.96));
    await expect(run.categorize(input())).resolves.toEqual({
      category: "Pets",
      merchant: "Example Kennels",
      confidence: 0.96,
      reasoning: "Looks like Pets.",
    });
    expect(requests.map(({ model }) => model)).toEqual([CLASSIFY_MODEL]);
    expect(run.summary()).toMatchObject({ calls: 1, failures: [] });
    expect(run.summary().costUsd).toBeGreaterThan(0);
  });

  it("researches an unsure result and takes the second answer", async () => {
    const { run, requests } = startRun((request, index) => {
      if (isResearch(request)) return searched("It boards dogs.");
      return answer("Pets", index === 0 ? 0.5 : 0.93);
    });
    await expect(run.categorize(input())).resolves.toMatchObject({
      category: "Pets",
      confidence: 0.93,
    });
    expect(requests.map(({ model }) => model)).toEqual([
      CLASSIFY_MODEL,
      RESEARCH_MODEL,
      VERIFY_MODEL,
    ]);
    expect(requests[1]?.body).not.toContain("42.00");
    expect(requests[2]?.body).toContain("It boards dogs.");
    // The search itself costs $0.01 on top of the tokens.
    expect(run.summary().costUsd).toBeGreaterThan(0.01);
  });

  it("researches a merchant once per run", async () => {
    const { run, requests } = startRun((request) =>
      isResearch(request) ? searched("It boards dogs.") : answer("Pets", 0.7),
    );
    await run.categorize(input());
    await run.categorize(input({ id: "tx-2", amountCents: -900n }));
    expect(requests.filter((request) => isResearch(request))).toHaveLength(1);
  });

  it("checks a large result again without research", async () => {
    const { run, requests } = startRun(() => answer("Pets", 0.97));
    await run.categorize(input({ amountCents: -50_000n }));
    expect(requests).toHaveLength(2);
    expect(requests.some((request) => isResearch(request))).toBe(false);
  });

  it("keeps a disagreement between passes below auto-approval", async () => {
    const { run } = startRun((_, index) =>
      answer(index === 0 ? "Software" : "Pets", 0.99),
    );
    await expect(
      run.categorize(input({ amountCents: -90_000n })),
    ).resolves.toEqual({
      category: "Pets",
      merchant: "Example Kennels",
      confidence: 0.5,
      reasoning: "A first check suggested Software. Looks like Pets.",
    });
  });

  it("lowers a merchant that gets two categories on one account", async () => {
    const { run } = startRun((_, index) =>
      answer(index === 1 ? "Software" : "Pets", 0.95),
    );
    await run.categorize(input());
    await expect(run.categorize(input({ id: "tx-2" }))).resolves.toMatchObject({
      category: "Software",
      confidence: 0.5,
    });
    await expect(
      run.categorize(input({ id: "tx-3", accountName: "Other Card" })),
    ).resolves.toMatchObject({ confidence: 0.95 });
  });
});

describe("categories and types", () => {
  it("fails a transaction whose answer is not a listed category", async () => {
    const { run, requests } = startRun(() => answer("Dog Things", 0.99));
    await expect(run.categorize(input())).resolves.toBeNull();
    expect(requests).toHaveLength(3);
    expect(run.summary()).toMatchObject({
      calls: 3,
      failures: [{ transactionId: "tx-1", kind: "invalid_answer" }],
    });
  });

  it("offers neither Uncategorized nor income for untyped money out", async () => {
    const { run, requests } = startRun(() => answer("Pets", 0.95));
    await run.categorize(input());
    const format = JSON.stringify(requests[0]?.text);
    expect(format).toContain('["Pets","Software","Credit Card Payment"]');
  });

  it("checks again before an untyped transaction becomes a transfer", async () => {
    const { run, requests } = startRun(() =>
      answer("Credit Card Payment", 0.97),
    );
    await run.categorize(input());
    expect(requests).toHaveLength(2);
  });

  it("leaves a change of type to the pipeline's Transfer Guard, in one call", async () => {
    const { run, requests } = startRun(() =>
      answer("Credit Card Payment", 0.99),
    );
    const decision = await categorizeTransaction(
      transaction({ category: "Software", amountCents: -90_000n }),
      { categories: CATEGORIES, llmCategorizer: run },
    );
    expect(decision).toMatchObject({
      status: "review",
      confidence: 0,
      blockedByTransferGuard: [{ fromType: "expense", toType: "transfer" }],
    });
    expect(decision.category).toBeUndefined();
    expect(requests).toHaveLength(1);
  });
});

function gatewayError(status: number, message: string, code = "error") {
  return Response.json({ error: { code, message } }, { status });
}

describe("failures", () => {
  it("gives no category while the gateway is down, then stops trying", async () => {
    // A timeout is not retried, so the test has no backoff to wait for.
    const { run, requests } = startRun(() => {
      throw new DOMException("timed out", "TimeoutError");
    });
    for (const id of ["a", "b", "c", "d"]) {
      await expect(run.categorize(input({ id }))).resolves.toBeNull();
    }
    expect(requests).toHaveLength(3);
    const { failures } = run.summary();
    expect(failures.map(({ kind }) => kind)).toEqual(
      Array.from({ length: 4 }, () => "gateway_unavailable"),
    );
    expect(failures[3]?.message).toContain("Not attempted");
  });

  it("reports a gateway outage after its retries", async () => {
    const { run, requests } = startRun(() =>
      Response.json(
        { error: { message: "upstream unavailable" } },
        { status: 503, headers: { "retry-after-ms": "1" } },
      ),
    );
    await expect(run.categorize(input())).resolves.toBeNull();
    expect(requests).toHaveLength(3);
    expect(run.summary().failures).toMatchObject([
      { kind: "gateway_unavailable" },
    ]);
  });

  it("drops the first answer when the second pass fails", async () => {
    const { run } = startRun((_, index) => {
      if (index === 0) return answer("Pets", 0.97);
      throw new DOMException("timed out", "TimeoutError");
    });
    await expect(
      run.categorize(input({ amountCents: -90_000n })),
    ).resolves.toBeNull();
  });

  it("stops at once when a gateway budget is spent", async () => {
    const { run, requests } = startRun(() =>
      gatewayError(
        429,
        "budget exceeded: daily budget hard limit ($3.0000) reached for key 'finance' (spent $3.0100)",
        "budget_exceeded",
      ),
    );
    await run.categorize(input({ id: "a" }));
    await run.categorize(input({ id: "b" }));
    expect(requests).toHaveLength(1);
    expect(run.summary().failures).toMatchObject([
      { transactionId: "a", kind: "budget_exceeded" },
      { transactionId: "b", kind: "budget_exceeded" },
    ]);
  });

  it("does not give up on the queue for rows the provider refuses", async () => {
    const { run } = startRun((request) =>
      request.body.includes("BAD")
        ? gatewayError(400, "content not allowed")
        : answer("Pets", 0.95),
    );
    for (const id of ["a", "b", "c"]) {
      await run.categorize(input({ id, merchant: `BAD ${id}` }));
    }
    await expect(run.categorize(input({ id: "d" }))).resolves.toMatchObject({
      category: "Pets",
    });
    expect(run.summary()).toMatchObject({
      stopped: false,
      failures: ["a", "b", "c"].map((transactionId) => ({
        transactionId,
        kind: "request_rejected",
        isOwn: true,
      })),
    });
  });

  it("throws a typed error when the key may not use the model", async () => {
    const { run } = startRun(() =>
      gatewayError(
        403,
        "virtual key 'finance' is not permitted to use model 'gpt-6-luna'",
      ),
    );
    await expect(run.categorize(input())).rejects.toMatchObject({
      name: "LlmCategorizerError",
      kind: "access_denied",
    });
  });

  it("refuses to start without gateway credentials", () => {
    expect(() =>
      createLlmCategorizerRun({ credentials: {}, limits: LIMITS }),
    ).toThrow("LLM_GATEWAY_URL");
  });
});

describe("run limits", () => {
  it.each([
    ["calls", { maxCallsPerRun: 1 }],
    ["cost", { maxCostUsdPerRun: 1e-6 }],
  ])("ends the run at its %s limit", async (_, limits) => {
    const { run, requests } = startRun(() => answer("Pets", 0.95), limits);
    await expect(run.categorize(input())).resolves.not.toBeNull();
    await expect(run.categorize(input({ id: "tx-2" }))).resolves.toBeNull();
    expect(requests).toHaveLength(1);
    expect(run.summary().failures).toMatchObject([
      { transactionId: "tx-2", kind: "run_limit" },
    ]);
  });

  it("counts what earlier batches of the run used", async () => {
    for (const spent of [
      { calls: LIMITS.maxCallsPerRun, costUsd: 0 },
      { calls: 0, costUsd: LIMITS.maxCostUsdPerRun },
    ]) {
      const { run, requests } = startRun(
        () => answer("Pets", 0.95),
        {},
        { spent },
      );
      await expect(run.categorize(input())).resolves.toBeNull();
      expect(requests).toHaveLength(0);
      expect(run.summary()).toMatchObject({
        calls: 0,
        costUsd: 0,
        stopped: true,
        failures: [{ kind: "run_limit", isOwn: false }],
      });
    }
  });

  it("starts nothing late in a batch", async () => {
    let now = 0;
    const { run, requests } = startRun(
      () => answer("Pets", 0.95),
      { startWindowMs: 100 },
      { now: () => now },
    );
    await expect(run.categorize(input())).resolves.not.toBeNull();
    now = 100;
    await expect(run.categorize(input({ id: "late" }))).resolves.toBeNull();
    expect(requests).toHaveLength(1);
    expect(run.summary()).toMatchObject({
      stopped: false,
      failures: [],
      notStarted: ["late"],
    });
  });

  it("gives up running calls at the end of a batch, and not the run", async () => {
    const run = createLlmCategorizerRun({
      credentials: {
        gateway: { url: "http://llm-gateway.test", apiKey: "test-key" },
      },
      limits: { ...LIMITS, maxConcurrency: 4, batchTimeoutMs: 5 },
      fetch: (_, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("timed out", "TimeoutError"));
          });
        }),
    });
    const ids = ["a", "b", "c", "d"];
    await Promise.all(ids.map((id) => run.categorize(input({ id }))));
    expect(run.summary()).toMatchObject({
      stopped: false,
      failures: ids.map(() => ({ kind: "gateway_unavailable", isOwn: true })),
    });
  });

  it("never sends more transactions at once than allowed", async () => {
    let active = 0;
    let peak = 0;
    const run = createLlmCategorizerRun({
      credentials: {
        gateway: { url: "http://llm-gateway.test", apiKey: "test-key" },
      },
      limits: LIMITS,
      fetch: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active -= 1;
        return answer("Pets", 0.95);
      },
    });
    const results = await Promise.all(
      ["a", "b", "c", "d", "e"].map((id) => run.categorize(input({ id }))),
    );
    expect(results.every((result) => result?.category === "Pets")).toBe(true);
    expect(peak).toBe(LIMITS.maxConcurrency);
  });

  it("uses exactly the models that its gateway key allows", () => {
    const key = VIRTUAL_KEYS_DESIRED_STATE.keys.find(
      ({ name }) => name === "finance",
    );
    expect(key?.models).toEqual([CLASSIFY_MODEL, VERIFY_MODEL]);
  });
});
