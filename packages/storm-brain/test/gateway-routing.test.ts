import type { ProviderCredentials } from "@shepherdjerred/llm-runtime";
import { describe, expect, test } from "vitest";
import { createBrain } from "#src/brain.ts";
import { ModerationRequestSchema } from "#src/moderation-schema.ts";

const GATEWAY_ONLY: ProviderCredentials = {
  gateway: {
    url: "http://llm-gateway.test:7480/",
    apiKey: "gateway-virtual-key",
    caller: "storm-brain",
  },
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

type Captured = { url: string; headers: Headers };

function moderationProvider(): Response {
  return Response.json({
    model: "omni-moderation-fixture",
    results: [
      {
        category_scores: {
          hate: 0,
          "hate/threatening": 0,
          harassment: 0,
          "harassment/threatening": 0,
        },
      },
    ],
  });
}

function brainWith(credentials: ProviderCredentials, captured: Captured[]) {
  return createBrain({
    model: "gpt-6-luna",
    decisionsModel: "gpt-6-luna",
    timeoutMs: 5000,
    credentials,
    fetcher: async (url, init) => {
      captured.push({ url, headers: new Headers(init.headers) });
      return moderationProvider();
    },
  });
}

describe("storm-brain provider routing", () => {
  test("moderation goes through the gateway with only gateway credentials", async () => {
    const captured: Captured[] = [];
    const brain = brainWith(GATEWAY_ONLY, captured);

    const decision = await brain.moderate(request);

    expect(decision.response.decision).toBe("allow");
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe(
      "http://llm-gateway.test:7480/openai/v1/moderations",
    );
    expect(captured[0]?.headers.get("authorization")).toBe(
      "Bearer gateway-virtual-key",
    );
    expect(captured[0]?.headers.get("x-llm-caller")).toBe("storm-brain");
  });

  test("the gateway wins over a leftover OpenAI key", async () => {
    const captured: Captured[] = [];
    const brain = brainWith(
      { ...GATEWAY_ONLY, openai: { apiKey: "leftover-openai-key" } },
      captured,
    );

    await brain.moderate(request);

    expect(captured[0]?.url).toBe(
      "http://llm-gateway.test:7480/openai/v1/moderations",
    );
    expect(captured[0]?.headers.get("authorization")).toBe(
      "Bearer gateway-virtual-key",
    );
  });

  test("without gateway credentials moderation keeps the direct OpenAI route", async () => {
    const captured: Captured[] = [];
    const brain = brainWith({ openai: { apiKey: "openai-key" } }, captured);

    await brain.moderate(request);

    expect(captured[0]?.url).toBe("https://api.openai.com/v1/moderations");
    expect(captured[0]?.headers.get("x-llm-caller")).toBeNull();
  });
});
