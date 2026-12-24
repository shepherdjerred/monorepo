import { describe, expect, test } from "vitest";
import { resolveVoiceProbeCredential } from "./voice-probe.ts";

describe("resolveVoiceProbeCredential", () => {
  test("prefers llm-gateway credentials and attributes calls to scout-voice-probe", () => {
    expect(
      resolveVoiceProbeCredential({
        LLM_GATEWAY_URL: "https://llm-gateway.tailnet-1a49.ts.net/",
        LLM_GATEWAY_API_KEY: "gw_fixture_virtualkey",
        LLM_GATEWAY_HOST: "macbook",
        VOICE_OPENAI_API_KEY: "sk-legacy",
      }),
    ).toEqual({
      apiKey: "gw_fixture_virtualkey",
      baseUrl: "https://llm-gateway.tailnet-1a49.ts.net/openai",
      headers: {
        "X-LLM-Caller": "scout-voice-probe",
        "X-LLM-Host": "macbook",
      },
    });
  });

  test("falls back to legacy VOICE_OPENAI_API_KEY when no gateway is configured", () => {
    expect(
      resolveVoiceProbeCredential({ VOICE_OPENAI_API_KEY: "sk-legacy" }),
    ).toEqual({ apiKey: "sk-legacy" });
  });

  test("fails loudly when neither gateway nor direct key is configured", () => {
    expect(() => resolveVoiceProbeCredential({})).toThrow(
      "Set LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY",
    );
  });
});
