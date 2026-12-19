import { describe, expect, it } from "vitest";
import { configuredSecretValues } from "./credential-redaction.ts";

describe("configuredSecretValues", () => {
  it("includes the llm-gateway virtual key the controller runs with", () => {
    expect(
      configuredSecretValues({ LLM_GATEWAY_API_KEY: "gateway-secret" }),
    ).toContain("gateway-secret");
  });

  it("includes the Gemini key used by the provider contract", () => {
    expect(
      configuredSecretValues({ GEMINI_API_KEY: "gemini-secret" }),
    ).toContain("gemini-secret");
  });
});
