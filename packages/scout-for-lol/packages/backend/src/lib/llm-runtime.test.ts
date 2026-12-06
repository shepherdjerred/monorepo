import { describe, expect, test, vi } from "vitest";
import {
  createTrackedToolRunner,
  openAiServiceTierOptions,
  optionalTemperature,
} from "#src/lib/llm-runtime.ts";

describe("optionalTemperature", () => {
  test("omits temperature for unknown or reasoning models that reject it", () => {
    expect(optionalTemperature("gpt-6-luna", 0.2)).toEqual({});
    expect(optionalTemperature("nonexistent-model-id", 0.2)).toEqual({});
  });

  test("includes temperature for catalog models that declare temperature support", () => {
    expect(optionalTemperature("gemini-3.7-flash", 0.2)).toEqual({
      temperature: 0.2,
    });
  });
});

describe("openAiServiceTierOptions", () => {
  test("requests ultrafast for supported models and preserves existing options", () => {
    const base = {
      openai: { strictJsonSchema: true, promptCacheKey: "scout.explore" },
      anthropic: { cacheControl: { type: "ephemeral" } },
    };

    expect(
      openAiServiceTierOptions({
        model: "gpt-6.1-sol",
        providerOptions: base,
        fallbackTier: "fast",
        reasoningEffort: "high",
      }),
    ).toEqual({
      openai: {
        strictJsonSchema: true,
        promptCacheKey: "scout.explore",
        reasoningEffort: "high",
        serviceTier: "ultrafast",
      },
      anthropic: { cacheControl: { type: "ephemeral" } },
    });
  });

  test("falls back to fallbackTier for non-ultrafast models", () => {
    expect(
      openAiServiceTierOptions({
        model: "gpt-6-luna",
        providerOptions: { openai: { store: false } },
        fallbackTier: "fast",
        reasoningEffort: "low",
      }),
    ).toEqual({
      openai: {
        store: false,
        reasoningEffort: "low",
        serviceTier: "fast",
      },
    });
  });

  test("returns original providerOptions untouched when no tier or reasoning effort applies", () => {
    const existing = { openai: { strictJsonSchema: true } };
    expect(
      openAiServiceTierOptions({
        model: "gpt-6-luna",
        providerOptions: existing,
      }),
    ).toBe(existing);
    expect(
      openAiServiceTierOptions({
        model: "gpt-6-luna",
        providerOptions: undefined,
      }),
    ).toBeUndefined();
  });
});

describe("createTrackedToolRunner", () => {
  test("counts calls, records success/error/limited metrics, and enforces maxCalls", async () => {
    const inc = vi.fn();
    const counter = { toolCalls: 0 };
    const track = createTrackedToolRunner({
      maxCalls: 2,
      limitMessage: "Too many tool calls.",
      counter,
      metric: { inc },
    });

    await expect(track("validate_query", () => "ok")).resolves.toBe("ok");
    await expect(
      track("run_query", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(track("format_query", () => "late")).rejects.toThrow(
      "Too many tool calls.",
    );

    expect(counter.toolCalls).toBe(3);
    expect(inc.mock.calls).toEqual([
      [{ tool_name: "validate_query", status: "success" }],
      [{ tool_name: "run_query", status: "error" }],
      [{ tool_name: "format_query", status: "limited" }],
    ]);
  });
});
