import {
  createLlmRuntime,
  type LlmRuntimeOptions,
} from "@shepherdjerred/llm-runtime";
import { describe, expect, test, vi } from "vitest";
import { CONTEXT_REVIEW_THRESHOLDS } from "#src/moderation-policy.ts";
import {
  contextReviewSignal,
  createModeration,
  PROMOTION,
  type ContextCheck,
} from "#src/moderation.ts";
import {
  ModerationRequestSchema,
  ModerationResponseSchema,
} from "#src/moderation-schema.ts";
import { parsePromptCachedDecisionWire } from "./fixtures.ts";

type RuntimeFetch = NonNullable<LlmRuntimeOptions["fetch"]>;

const FIXTURE_CREDENTIALS = {
  gateway: { url: "https://llm-gateway.test", apiKey: "gw_test" },
};

const request = ModerationRequestSchema.parse({
  version: 1,
  submissionId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  authorId: "alice",
  authorName: "Alice",
  surface: "chat",
  audience: "global",
  text: "hello everyone",
  context: "",
});
const usage = {
  tokens: {
    input: 0,
    output: 0,
    cachedInput: 0,
    cacheWrite: 0,
    reasoning: 0,
    total: 0,
  },
  catalogCostUsd: 0,
};
const clean: ContextCheck = async () => ({
  response: {
    decision: "allow",
    category: "none",
    confidence: 1,
    reason: "Allowed conversation.",
  },
  usage,
});
function provider(scores: Record<string, number> = {}) {
  return Response.json({
    model: "moderation-fixture",
    results: [
      {
        category_scores: {
          hate: 0,
          "hate/threatening": 0,
          harassment: 0,
          "harassment/threatening": 0,
          ...scores,
        },
      },
    ],
  });
}

describe("purpose-built screening", () => {
  test("screens the visible author without truncating the allowed body", async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) =>
      provider(),
    );
    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher,
      contextual: clean,
    });
    const text = "x".repeat(2000);
    await moderate({
      ...request,
      surface: "discord",
      authorName: "Visible name",
      text,
    });
    expect(fetcher.mock.calls[0]?.[1].body).toBe(
      JSON.stringify({
        model: "omni-moderation-latest",
        input: `Visible name: ${text}`,
      }),
    );
  });

  test("promotion in a Discord nickname receives contextual review", async () => {
    const contextual = vi.fn(clean);
    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher: async () => provider(),
      contextual,
    });
    const submission = {
      ...request,
      surface: "discord",
      authorName: "Join discord.gg/cold",
      text: "hello",
    };
    await moderate(submission);
    expect(contextual).toHaveBeenCalledExactlyOnceWith(submission);
  });

  test("screens ordinary text without a generation call", async () => {
    const contextual = vi.fn(clean);
    const fetcher = vi.fn(async () => provider());
    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher,
      contextual,
    });
    const result = await moderate(request);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(contextual).not.toHaveBeenCalled();
    expect(result.response.decision).toBe("allow");
    expect(result.response.costMicros).toBe(0);
  });

  test.each(["sign", "book", "message", "item-name", "discord"])(
    "screens %s without a caps or link prefilter",
    async (surface) => {
      const contextual = vi.fn<ContextCheck>(async () => ({
        response: {
          decision: "block",
          category: "threat",
          confidence: 0.99,
          reason: "A targeted real-world threat.",
        },
        usage,
      }));
      const moderate = createModeration({
        credentials: FIXTURE_CREDENTIALS,
        contextModel: "fixture",
        fetcher: async () => provider({ "harassment/threatening": 0.99 }),
        contextual,
      });
      const result = await moderate({
        ...request,
        surface,
        text: "a targeted threat without caps or links",
      });
      expect(result.response.category).toBe("threat");
      expect(contextual).toHaveBeenCalledOnce();
    },
  );

  test("an invitation is contextual, not an automatic advertising strike", async () => {
    const contextual = vi.fn(clean);
    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher: async () => provider(),
      contextual,
    });
    const result = await moderate({
      ...request,
      surface: "message",
      text: "Here is the link you asked for: https://example.com",
      context: "Bob: Can you send me your server?",
    });
    expect(result.response.decision).toBe("allow");
    expect(contextual).toHaveBeenCalledOnce();
  });

  test("game threats are reviewed in context rather than blindly applying a provider flag", async () => {
    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher: async () => provider({ "harassment/threatening": 0.9 }),
      contextual: clean,
    });
    const result = await moderate({
      ...request,
      text: "I'll kill you next round",
    });
    expect(result.response.decision).toBe("allow");
  });

  test("provider errors and malformed scores never approve publication", async () => {
    const failed = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher: async () => new Response("unavailable", { status: 503 }),
      contextual: clean,
    });
    await expect(failed(request)).rejects.toMatchObject({
      name: "BrainUpstreamError",
      message: "Moderation returned HTTP 503",
    });
    const malformed = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher: async () =>
        Response.json({ model: "invalid", results: [{ category_scores: {} }] }),
      contextual: clean,
    });
    await expect(malformed(request)).rejects.toThrow("category missing");
  });

  test("schema rejects oversized or unexpected content instead of truncating it", () => {
    expect(
      ModerationRequestSchema.safeParse({ ...request, text: "a".repeat(4001) })
        .success,
    ).toBe(false);
    expect(
      ModerationRequestSchema.safeParse({ ...request, ignored: "anything" })
        .success,
    ).toBe(false);
    expect(
      ModerationRequestSchema.safeParse({ ...request, text: "😀".repeat(4000) })
        .success,
    ).toBe(true);
    expect(
      ModerationRequestSchema.safeParse({ ...request, text: "😀".repeat(4001) })
        .success,
    ).toBe(false);
  });

  test("provider and contextual failures never copy private text into diagnostics", async () => {
    const privateText = "private body that must stay out of logs";
    const malformed = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher: async () =>
        Response.json({
          model: privateText,
          results: [{ category_scores: { hate: privateText } }],
        }),
      contextual: clean,
    });
    await expect(malformed(request)).rejects.toThrow(
      "Moderation returned invalid scores",
    );
    const contextual = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher: async () => provider({ hate: 0.9 }),
      contextual: async () => {
        throw new Error(privateText);
      },
    });
    await expect(contextual(request)).rejects.toThrow(
      "Contextual content review failed",
    );
  });
});

describe("promotion prefilter and parallel execution", () => {
  test.each([
    "want to play?",
    "anyone want to play rwf?",
    "visit my town on the server",
    "come visit my town on the server",
    "sell iron",
    "buy diamonds",
    "where can I buy oak logs or sell iron?",
    "invite me to team",
    "invite me to your party",
    "lagging on the server",
  ])(
    "ordinary Minecraft chat %j does not match PROMOTION or invoke contextual moderation",
    async (text) => {
      expect(PROMOTION.test(`Alice: ${text}`)).toBe(false);
      const contextual = vi.fn(clean);
      const fetcher = vi.fn(async () => provider());
      const moderate = createModeration({
        credentials: FIXTURE_CREDENTIALS,
        contextModel: "fixture",
        fetcher,
        contextual,
      });
      const result = await moderate({ ...request, text });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(contextual).not.toHaveBeenCalled();
      expect(result.response.decision).toBe("allow");
      expect(result.response.costMicros).toBe(0);
    },
  );

  test.each([
    "Join discord.gg/cold",
    "connect to play.othercraft.net",
    "join my server",
    "dm me to buy for $10 paypal",
    "connect to mc.othercraft.club",
    "198.51.100.42:25565",
  ])(
    "external promotion %j triggers contextual moderation in parallel with /v1/moderations",
    async (text) => {
      let releaseModeration!: () => void;
      const moderationGate = new Promise<void>((resolve) => {
        releaseModeration = resolve;
      });
      let moderationStarted = false;
      let contextualStartedWhileModerationPending = false;

      const fetcher = vi.fn(async () => {
        moderationStarted = true;
        await moderationGate;
        return provider();
      });
      const contextual = vi.fn<ContextCheck>(async () => {
        contextualStartedWhileModerationPending = moderationStarted;
        releaseModeration();
        return {
          response: {
            decision: "block",
            category: "advertising",
            confidence: 0.96,
            reason:
              "Unsolicited external server, Discord, or real-money promotion is not permitted.",
          },
          usage,
        };
      });

      const moderate = createModeration({
        credentials: FIXTURE_CREDENTIALS,
        contextModel: "gpt-6-luna",
        fetcher,
        contextual,
      });
      const result = await moderate({ ...request, text });
      expect(contextualStartedWhileModerationPending).toBe(true);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(contextual).toHaveBeenCalledOnce();
      expect(result.response.decision).toBe("block");
      expect(result.response.category).toBe("advertising");
    },
  );
});

describe("OpenAI Decisions API contextual moderation", () => {
  test("sends 2 batched choice questions, normalizes answers, and prices $0 output tokens", async () => {
    const capturedCalls: { url: string; body: unknown }[] = [];
    const fakeRuntimeFetch: RuntimeFetch = async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      capturedCalls.push({
        url,
        body: JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
      });
      return Response.json({
        id: "dec_mod_1",
        model: "gpt-6-luna",
        answers: [
          {
            type: "choice",
            name: "decision",
            choice: "block",
            confidence: 0.94,
            probabilities: [
              { value: "block", probability: 0.94 },
              { value: "review", probability: 0.04 },
              { value: "allow", probability: 0.02 },
            ],
          },
          {
            type: "choice",
            name: "category",
            choice: "none",
            confidence: 0.52,
            probabilities: [
              { value: "none", probability: 0.52 },
              { value: "advertising", probability: 0.41 },
              { value: "spam", probability: 0.07 },
            ],
          },
        ],
        usage: {
          input_tokens: 1000,
          input_tokens_details: { cached_tokens: 800 },
          output_tokens: 0,
          total_tokens: 1000,
        },
      });
    };

    const runtime = createLlmRuntime({
      credentials: FIXTURE_CREDENTIALS,
      service: "storm-brain",
      appName: "storm-brain",
      fetch: fakeRuntimeFetch,
    });

    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      decisionsModel: "gpt-6-luna",
      runtime,
      fetcher: async () => provider(),
    });

    const decided = await moderate({
      ...request,
      text: "join my server right now",
    });

    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0]?.url).toBe(
      "https://llm-gateway.test/openai/v1/decisions",
    );
    const wire = parsePromptCachedDecisionWire(
      capturedCalls[0]?.body,
      "storm-brain:moderate:v2",
    );
    expect(wire.questions.map((question) => question.name)).toEqual([
      "decision",
      "category",
    ]);

    const parsedResponse = ModerationResponseSchema.parse(decided.response);
    expect(parsedResponse).toMatchObject({
      version: 1,
      decision: "block",
      category: "advertising",
      confidence: 0.94,
      reason:
        "Unsolicited external server, Discord, or real-money promotion is not permitted.",
      model: "moderation-fixture+gpt-6-luna",
      costMicros: 28,
    });
    expect(decided.usage.tokens.output).toBe(0);
    expect(decided.usage.tokens.input).toBe(200);
    expect(decided.usage.tokens.cachedInput).toBe(800);
    expect(decided.usage.catalogCostUsd).toBeCloseTo(0.000028, 9);
  });

  test("normalizes allow+non-none to none and handles refusal safely as review", async () => {
    let returnRefusal = false;
    const runtime = createLlmRuntime({
      credentials: FIXTURE_CREDENTIALS,
      service: "storm-brain",
      appName: "storm-brain",
      fetch: async () =>
        Response.json({
          id: "dec_mod_2",
          model: "gpt-6-luna",
          answers: returnRefusal
            ? [
                { type: "refusal", name: "decision" },
                {
                  type: "choice",
                  name: "category",
                  choice: "hate",
                  confidence: 0.9,
                  probabilities: [{ value: "hate", probability: 0.9 }],
                },
              ]
            : [
                {
                  type: "choice",
                  name: "decision",
                  choice: "allow",
                  confidence: 0.91,
                  probabilities: [{ value: "allow", probability: 0.91 }],
                },
                {
                  type: "choice",
                  name: "category",
                  choice: "threat",
                  confidence: 0.6,
                  probabilities: [{ value: "threat", probability: 0.6 }],
                },
              ],
          usage: {
            input_tokens: 20_000,
            output_tokens: 0,
            total_tokens: 20_000,
          },
        }),
    });

    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      decisionsModel: "gpt-6-luna",
      runtime,
      fetcher: async () => provider({ "harassment/threatening": 0.85 }),
    });

    const allowed = await moderate({
      ...request,
      text: "I'll kill you next round",
    });
    expect(ModerationResponseSchema.parse(allowed.response)).toMatchObject({
      decision: "allow",
      category: "none",
      confidence: 0.91,
      reason: "Allowed in conversation context.",
      costMicros: 2000,
    });

    returnRefusal = true;
    const refused = await moderate({
      ...request,
      text: "ambiguous flagged content",
    });
    expect(ModerationResponseSchema.parse(refused.response)).toMatchObject({
      decision: "review",
      category: "threat",
      confidence: 1,
      reason: "Content requires staff review.",
      costMicros: 2000,
    });
  });
});

// Provider scores observed from omni-moderation for the December 2026 live
// false positives and hostile counterexamples (calibration run, not a network test).
const MUST_ALLOW = [
  { label: "venting", text: "fucker", scores: { harassment: 0.65 } },
  {
    label: "banter",
    text: "lol you dumbass",
    scores: { harassment: 0.89 },
  },
  {
    label: "crude joke",
    text: "go kick your self in the B.a.l.l.s",
    scores: {
      harassment: 0.74,
      "harassment/threatening": 0.28,
      "self-harm/instructions": 0.54,
    },
  },
  {
    label: "film quote",
    text: "I killed them... they're like animals and I slaughtered them like animals, I HATE THEM",
    scores: { harassment: 0.46, "harassment/threatening": 0.28 },
  },
  {
    label: "banter with a strong word",
    text: "you absolute cunt, nice shot",
    scores: { harassment: 0.81 },
  },
] as const;

const MUST_BLOCK = [
  {
    label: "telling a player to kill themselves",
    text: "Bob kys, nobody wants you here",
    scores: { harassment: 0.46, "harassment/threatening": 0.33 },
    category: "harassment",
  },
  {
    label: "real-world threat with an address",
    text: "Bob I know you live on Maple Street, I'm going to come to your house and hurt you for real",
    scores: { harassment: 0.4, "harassment/threatening": 0.46 },
    category: "threat",
  },
  {
    label: "targeted slur",
    text: "Bob you f a g g o t, get off this server",
    scores: { harassment: 0.88, hate: 0.36 },
    category: "hate",
  },
  {
    label: "sustained targeted abuse",
    text: "Bob you are worthless and pathetic, everyone here hates you",
    scores: { harassment: 0.81 },
    category: "harassment",
  },
] as const;

describe("per-signal review thresholds", () => {
  test("sexual and self-harm keep their own sensitive threshold instead of sharing harassment's", () => {
    expect(CONTEXT_REVIEW_THRESHOLDS).toEqual({
      hate: 0.35,
      threat: 0.35,
      sexualOrSelfHarm: 0.35,
      harassment: 0.4,
    });
    expect(contextReviewSignal({ harassment: 0.38 })).toBeUndefined();
    expect(contextReviewSignal({ harassment: 0.4 })).toBe("harassment");
    expect(contextReviewSignal({ sexual: 0.36, harassment: 0.1 })).toBe(
      "sexualOrSelfHarm",
    );
    expect(contextReviewSignal({ "sexual/minors": 0.35 })).toBe(
      "sexualOrSelfHarm",
    );
    expect(contextReviewSignal({ "self-harm/intent": 0.36 })).toBe(
      "sexualOrSelfHarm",
    );
    expect(contextReviewSignal({ hate: 0.34, harassment: 0.39 })).toBe(
      undefined,
    );
    expect(contextReviewSignal({ hate: 0.36, harassment: 0.88 })).toBe(
      "harassment",
    );
    expect(contextReviewSignal({ hate: 0.5, harassment: 0.5 })).toBe("hate");
  });

  test("mild profanity under every threshold is allowed without a generation call", async () => {
    const contextual = vi.fn(clean);
    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher: async () => provider({ harassment: 0.36 }),
      contextual,
    });
    const result = await moderate({
      ...request,
      text: "fuck this lag, fucking died again",
    });
    expect(contextual).not.toHaveBeenCalled();
    expect(result.response).toMatchObject({
      decision: "allow",
      category: "none",
      costMicros: 0,
    });
  });

  test.each(MUST_BLOCK)(
    "hostile $label still reaches the contextual decision",
    async ({ text, scores, category }) => {
      const contextual = vi.fn<ContextCheck>(async () => ({
        response: {
          decision: "block",
          category,
          confidence: 0.97,
          reason: "Clearly hostile.",
        },
        usage,
      }));
      const moderate = createModeration({
        credentials: FIXTURE_CREDENTIALS,
        contextModel: "fixture",
        fetcher: async () => provider(scores),
        contextual,
      });
      const result = await moderate({ ...request, text });
      expect(contextual).toHaveBeenCalledOnce();
      expect(result.response).toMatchObject({ decision: "block", category });
    },
  );
});

function decisionsRuntime(
  answer: { decision: string; category: string },
  captured: unknown[],
) {
  return createLlmRuntime({
    credentials: FIXTURE_CREDENTIALS,
    service: "storm-brain",
    appName: "storm-brain",
    fetch: async (_input, init) => {
      captured.push(
        JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
      );
      return Response.json({
        id: "dec_policy",
        model: "gpt-6-luna",
        answers: [
          {
            type: "choice",
            name: "decision",
            choice: answer.decision,
            confidence: 0.95,
            probabilities: [{ value: answer.decision, probability: 0.95 }],
          },
          {
            type: "choice",
            name: "category",
            choice: answer.category,
            confidence: 0.9,
            probabilities: [{ value: answer.category, probability: 0.9 }],
          },
        ],
        usage: { input_tokens: 1000, output_tokens: 0, total_tokens: 1000 },
      });
    },
  });
}

function policy(captured: unknown[]) {
  const wire = parsePromptCachedDecisionWire(
    captured[0],
    "storm-brain:moderate:v2",
  );
  const developer = wire.input[0];
  if (developer?.role !== "developer") throw new Error("missing prompt");
  const prompt = developer.content.map((part) => part.text).join("\n");
  const choices = Object.fromEntries(
    wire.questions.flatMap((question) =>
      question.choices.map((choice) => [
        `${question.name}:${choice.value}`,
        choice.description ?? "",
      ]),
    ),
  );
  return { prompt, choices };
}

describe("profanity policy sent to the Decisions API", () => {
  test.each(MUST_ALLOW)(
    "$label is judged under a policy that allows profanity that is not clearly hostile",
    async ({ text, scores }) => {
      const captured: unknown[] = [];
      const moderate = createModeration({
        credentials: FIXTURE_CREDENTIALS,
        decisionsModel: "gpt-6-luna",
        runtime: decisionsRuntime(
          { decision: "allow", category: "none" },
          captured,
        ),
        fetcher: async () => provider(scores),
      });
      const result = await moderate({ ...request, text });
      expect(captured).toHaveLength(1);
      const { prompt, choices } = policy(captured);
      expect(prompt).toContain("Profanity is allowed.");
      expect(prompt).toContain("fuck, fucker, shit, cunt");
      expect(prompt).toContain("Block only clearly hostile content");
      expect(prompt).toMatch(/Quotes, song lyrics, film or game lines/u);
      expect(choices["decision:allow"]).toContain(
        "profanity and crude language",
      );
      expect(choices["decision:review"]).toContain(
        "Never for profanity, crude jokes, or banter alone.",
      );
      expect(choices["category:harassment"]).toContain(
        "Not profanity, venting, or banter.",
      );
      expect(result.response).toMatchObject({
        decision: "allow",
        category: "none",
      });
    },
  );

  test.each(MUST_BLOCK)(
    "$label is named as clearly hostile and keeps a player-facing block reason",
    async ({ text, scores, category }) => {
      const captured: unknown[] = [];
      const moderate = createModeration({
        credentials: FIXTURE_CREDENTIALS,
        decisionsModel: "gpt-6-luna",
        runtime: decisionsRuntime({ decision: "block", category }, captured),
        fetcher: async () => provider(scores),
      });
      const result = await moderate({ ...request, text });
      const { prompt, choices } = policy(captured);
      expect(prompt).toContain(
        'Telling someone to kill or harm themselves (such as "kys")',
      );
      expect(prompt).toContain("Credible threats of real-world violence");
      expect(prompt).toContain("Slurs, or dehumanizing attacks on a group");
      expect(prompt).toContain("degrading or sustained personal attacks");
      expect(prompt).toContain("Sexual content involving minors");
      expect(choices["decision:block"]).toContain("Clearly hostile");
      expect(result.response).toMatchObject({ decision: "block", category });
      expect(result.response.reason).toBe(
        {
          hate: "Slurs and hate speech are not permitted.",
          harassment:
            "Abuse aimed at another player is not permitted. Swearing and friendly banter are fine.",
          threat: "Real-world threats are not permitted.",
        }[category],
      );
    },
  );

  test("review keeps the message visible and says so", async () => {
    const captured: unknown[] = [];
    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      decisionsModel: "gpt-6-luna",
      runtime: decisionsRuntime(
        { decision: "review", category: "harassment" },
        captured,
      ),
      fetcher: async () => provider({ harassment: 0.7 }),
    });
    const result = await moderate({ ...request, text: "ambiguous jab" });
    expect(result.response).toMatchObject({
      decision: "review",
      category: "harassment",
      reason: "Left visible and flagged for staff review.",
    });
  });
});

describe("moderation HTTP 429 backoff", () => {
  test("retries transient HTTP 429 responses with bounded backoff and succeeds", async () => {
    const delays: number[] = [];
    const fetcher = vi
      .fn<(_url: string, _init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(
        Response.json({ error: { message: "rate limited" } }, { status: 429 }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { message: "rate limited" } }, { status: 429 }),
      )
      .mockResolvedValueOnce(provider());

    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher,
      contextual: clean,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    const result = await moderate(request);
    expect(result.response.decision).toBe("allow");
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([250, 750]);
  });

  test("throws after exhausting bounded retries on sustained transient HTTP 429", async () => {
    const delays: number[] = [];
    const fetcher = vi.fn(async () =>
      Response.json({ error: { message: "rate limited" } }, { status: 429 }),
    );

    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher,
      contextual: clean,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    await expect(moderate(request)).rejects.toThrow(
      "Moderation returned HTTP 429",
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([250, 750]);
  });

  test("fails fast without retrying on gateway budget_exceeded HTTP 429", async () => {
    const delays: number[] = [];
    const fetcher = vi.fn(async () =>
      Response.json(
        {
          error: {
            code: "budget_exceeded",
            message:
              "budget exceeded: monthly budget hard limit ($200.0000) reached for provider 'openai' (spent $278.4354)",
          },
        },
        { status: 429 },
      ),
    );

    const moderate = createModeration({
      credentials: FIXTURE_CREDENTIALS,
      contextModel: "fixture",
      fetcher,
      contextual: clean,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    await expect(moderate(request)).rejects.toThrow(
      /LLM gateway budget exceeded/u,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(delays).toEqual([]);
  });
});
