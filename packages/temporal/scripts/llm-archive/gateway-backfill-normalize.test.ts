import { describe, expect, test } from "vitest";
import type { ArchivedSpanIndexRow } from "@shepherdjerred/llm-observability/llm-traces";
import {
  isLegacyV1Service,
  normalizeLegacyRowForGateway,
} from "./gateway-backfill-normalize.ts";

function makeRow(
  overrides: Partial<ArchivedSpanIndexRow>,
): ArchivedSpanIndexRow {
  return {
    s3Key: "llm/svc/prov/2026/12/16/abc.json.gz",
    traceId: "trace-1",
    spanId: "span-1",
    capturedAtMs: 1_765_843_200_000,
    service: "temporal-promotion-worker",
    provider: "openai",
    callSite: "promotion.run",
    requestModel: "gpt-5.6-luna",
    responseModel: "gpt-5.6-luna",
    responseId: null,
    finishReason: null,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    hasToolIo: false,
    bytesCompressed: 100,
    bytesUncompressed: 200,
    ...overrides,
  };
}

describe("gateway-backfill-normalize", () => {
  test("excludes non-v1 openrouter-broadcast subtree and keeps v1 services", () => {
    expect(isLegacyV1Service("openrouter-broadcast")).toBe(false);
    expect(isLegacyV1Service("scout-backend")).toBe(true);
    expect(isLegacyV1Service("temporal-promotion-worker")).toBe(true);
  });

  test("maps legacy SDK provider aliases to canonical gateway providers", () => {
    expect(
      normalizeLegacyRowForGateway(makeRow({ provider: "codex_sdk" })).provider,
    ).toBe("openai");
    expect(
      normalizeLegacyRowForGateway(
        makeRow({
          provider: "claude_code_cli",
          requestModel: "claude-opus-4-8",
        }),
      ).provider,
    ).toBe("anthropic");
    expect(
      normalizeLegacyRowForGateway(
        makeRow({
          provider: "claude_code_sdk",
          requestModel: null,
          responseModel: null,
        }),
      ).provider,
    ).toBe("anthropic");
    const gemini = normalizeLegacyRowForGateway(
      makeRow({
        provider: "gemini",
        requestModel: "models/gemini-3-pro-image-preview",
        responseModel: "gemini-3-pro-image-preview",
      }),
    );
    expect(gemini.provider).toBe("google");
    expect(gemini.requestModel).toBe("gemini-3-pro-image-preview");
    expect(gemini.responseModel).toBe("gemini-3-pro-image-preview");
  });

  test("resolves openrouter and unknown providers from prefixed or bare model names", () => {
    const prefixed = normalizeLegacyRowForGateway(
      makeRow({
        provider: "openrouter",
        requestModel: "openai/gpt-5.6-sol",
        responseModel: null,
      }),
    );
    expect(prefixed.provider).toBe("openai");
    expect(prefixed.requestModel).toBe("gpt-5.6-sol");

    const bare = normalizeLegacyRowForGateway(
      makeRow({
        provider: "unknown",
        requestModel: "gpt-5.4-mini",
        responseModel: null,
      }),
    );
    expect(bare.provider).toBe("openai");
    expect(bare.requestModel).toBe("gpt-5.4-mini");
  });

  test("fails loudly when provider and model cannot be mapped", () => {
    expect(() =>
      normalizeLegacyRowForGateway(
        makeRow({
          provider: "unknown",
          requestModel: "mystery-model-1",
          responseModel: null,
        }),
      ),
    ).toThrow(/Cannot map legacy archive provider/u);
  });
});
