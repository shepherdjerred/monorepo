import { describe, expect, test, vi } from "vitest";
import {
  createContentModeration,
  createTextModeration,
  GatewayBudgetExceededError,
  gatewayBudgetExceededFrom,
  TextModerationError,
} from "#src/index.ts";

test("classifies image bytes through the gateway without an external image URL", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({
      model: "omni-moderation-latest",
      results: [
        { flagged: true, categories: { violence: true, sexual: false } },
      ],
    }),
  );
  const classify = createContentModeration({ credentials, fetcher });
  await expect(
    classify({
      kind: "image",
      contentType: "image/png",
      bytes: Uint8Array.of(137, 80, 78, 71),
    }),
  ).resolves.toEqual({
    model: "omni-moderation-latest",
    flagged: true,
    categories: ["violence"],
  });
  expect(fetcher).toHaveBeenCalledWith(
    "https://llm-gateway.test/openai/v1/moderations",
    expect.objectContaining({
      body: JSON.stringify({
        model: "omni-moderation-latest",
        input: [
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,iVBORw==" },
          },
        ],
      }),
    }),
  );
});

const credentials = {
  gateway: { url: "https://llm-gateway.test", apiKey: "gw_test" },
};
const scores = {
  hate: 0,
  "hate/threatening": 0,
  harassment: 0.6,
  "harassment/threatening": 0,
};
const result = {
  model: "moderation-fixture",
  results: [{ category_scores: scores }],
};

describe("dedicated text moderation transport", () => {
  test("sends the dedicated model and returns validated scores without logging bodies", async () => {
    const fetcher = vi.fn(async () => Response.json(result));
    const classify = createTextModeration({ credentials, fetcher });
    expect(await classify("private test content")).toEqual({
      model: result.model,
      scores,
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://llm-gateway.test/openai/v1/moderations",
      {
        method: "POST",
        headers: {
          authorization: "Bearer gw_test",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "omni-moderation-latest",
          input: "private test content",
        }),
        signal: expect.any(AbortSignal),
      },
    );
  });

  test("requires explicitly configured LLM gateway credentials", () => {
    expect(() => createTextModeration({ credentials: {} })).toThrow(
      TextModerationError,
    );
    expect(() =>
      createTextModeration({
        credentials: {
          gateway: { url: "https://llm-gateway.test", apiKey: " " },
        },
      }),
    ).toThrow(TextModerationError);
  });

  test.each([401, 403, 429, 503])(
    "preserves HTTP %s without disclosing the body",
    async (status) => {
      const classify = createTextModeration({
        credentials,
        fetcher: async () =>
          new Response("private provider details", { status }),
      });
      await expect(classify("private test content")).rejects.toThrow(
        `Moderation returned HTTP ${status.toString()}`,
      );
    },
  );

  test.each([
    {
      scope: "virtual_key",
      period: "daily",
      owner: "key 'storm-brain'",
      message:
        "budget exceeded: daily budget hard limit ($2.0000) reached for key 'storm-brain' (spent $2.0100)",
    },
    {
      scope: "provider",
      period: "monthly",
      owner: "provider 'openai'",
      message:
        "budget exceeded: monthly budget hard limit ($25.0000) reached for provider 'openai' (spent $25.0500)",
    },
    {
      scope: "global",
      period: "monthly",
      owner: "all providers",
      message:
        "budget exceeded: monthly budget hard limit ($100.0000) reached for all providers (spent $100.5000)",
    },
  ] as const)(
    "recognizes llm-gateway HTTP 429 budget_exceeded ($scope) while keeping transient 429 bodies hidden",
    async ({ scope, period, owner, message }) => {
      const classify = createTextModeration({
        credentials,
        fetcher: async () =>
          Response.json(
            { error: { code: "budget_exceeded", message } },
            { status: 429 },
          ),
      });
      let caught: unknown;
      try {
        await classify("private test content");
      } catch (error: unknown) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(TextModerationError);
      expect(caught).toMatchObject({
        status: 429,
        budgetExceeded: true,
      });
      expect(String(caught)).toContain("LLM gateway budget exceeded");
      const gatewayBudget = gatewayBudgetExceededFrom(caught);
      expect(gatewayBudget).toBeInstanceOf(GatewayBudgetExceededError);
      expect(gatewayBudget).toMatchObject({
        code: "budget_exceeded",
        scope,
        period,
        owner,
      });
    },
  );

  test.each([
    {
      code: "rate_limited",
      message:
        "rate limited: RPM limit (60/min) exceeded for key 'storm-brain'",
    },
    {
      code: "rate_limit_exceeded",
      message: "private upstream rate limit diagnostic",
    },
  ])(
    "keeps transient 429 $code hidden and marks budgetExceeded false",
    async (errorBody) => {
      const classify = createTextModeration({
        credentials,
        fetcher: async () =>
          Response.json({ error: errorBody }, { status: 429 }),
      });
      let caught: unknown;
      try {
        await classify("private test content");
      } catch (error: unknown) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(TextModerationError);
      expect(caught).toMatchObject({
        status: 429,
        budgetExceeded: false,
        message: "Moderation returned HTTP 429",
      });
      expect(gatewayBudgetExceededFrom(caught)).toBeUndefined();
    },
  );

  test("transport failures do not expose exception details", async () => {
    const classify = createTextModeration({
      credentials,
      fetcher: async () => {
        throw new Error("private provider details");
      },
    });
    await expect(classify("private test content")).rejects.toThrow(
      "Moderation transport failed",
    );
  });

  test("rejects malformed JSON without disclosing provider details", async () => {
    const classify = createTextModeration({
      credentials,
      fetcher: async () => new Response("private invalid JSON"),
    });
    await expect(classify("private test content")).rejects.toThrow(
      "Moderation returned invalid JSON",
    );
  });

  test.each([
    { model: "fixture", results: [] },
    {
      model: "fixture",
      results: [{ category_scores: { hate: "private details" } }],
    },
    {
      model: "fixture",
      results: [{ category_scores: { ...scores, hate: 1.1 } }],
    },
  ])("rejects invalid response scores", async (body) => {
    const classify = createTextModeration({
      credentials,
      fetcher: async () => Response.json(body),
    });
    await expect(classify("private test content")).rejects.toThrow(
      "Moderation returned invalid scores",
    );
  });

  test("requires the categories used by content policies", async () => {
    const classify = createTextModeration({
      credentials,
      fetcher: async () =>
        Response.json({ model: "fixture", results: [{ category_scores: {} }] }),
    });
    await expect(classify("private test content")).rejects.toThrow(
      "Moderation category missing",
    );
  });
});
