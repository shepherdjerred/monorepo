import { afterEach, describe, expect, test } from "vitest";
import {
  resetGatewayWorkloadKeysForTests,
  takeGatewayWorkloadKeys,
} from "@shepherdjerred/llm-runtime/gateway-workloads";
import { loadConfig } from "@shepherdjerred/streambot/config/index.ts";
import { VOICE_REALTIME_MODEL } from "@shepherdjerred/streambot/voice/constants.ts";
import {
  curatorOpenAiAccess,
  openAiSdkOptions,
  requireVoiceOpenAiAccessFromEnv,
  resolveVoiceOpenAiAccess,
  voiceAudioEndpoint,
  voiceDecisionsCredentials,
  voiceRealtimeConnection,
} from "@shepherdjerred/streambot/voice/openai-access.ts";

const GATEWAY_ENV = {
  LLM_GATEWAY_URL: "http://llm-gateway.llm-gateway.svc.cluster.local:7480/",
  LLM_GATEWAY_API_KEY: "gw_streambot_test_key",
  LLM_GATEWAY_CALLER: "streambot",
};

const BASE_ENV = {
  BOT_TOKEN: "bot-token",
  USER_TOKENS: "user-token-a",
  ADMIN_IDS: "160509172704739328",
  VIDEOS_DIR: "/home/bots/StreamBot/videos",
  VOICE_ASSISTANT_ENABLED: "true",
};

function gatewayAccess() {
  const access = resolveVoiceOpenAiAccess(
    loadConfig({ ...BASE_ENV, ...GATEWAY_ENV, OPENAI_API_KEY: "sk-legacy" })
      .voice,
  );
  if (access === undefined) throw new Error("expected gateway access");
  return access;
}

afterEach(resetGatewayWorkloadKeysForTests);

describe("streambot OpenAI access", () => {
  test("voice and curators share a key until each has its own", () => {
    const env: Record<string, string | undefined> = {
      ...BASE_ENV,
      ...GATEWAY_ENV,
    };
    expect(curatorOpenAiAccess(env)).toEqual(gatewayAccess());

    env["LLM_GATEWAY_WORKLOADS"] = "streambot-curators";
    env["LLM_GATEWAY_API_KEY_STREAMBOT_CURATORS"] = "curators-key";
    takeGatewayWorkloadKeys(env);
    expect(curatorOpenAiAccess(env)).toMatchObject({ apiKey: "curators-key" });
    expect(loadConfig(env).voice.gateway).toMatchObject({
      apiKey: GATEWAY_ENV.LLM_GATEWAY_API_KEY,
    });
  });

  test("the gateway wins over the legacy key when both are configured", () => {
    expect(gatewayAccess()).toEqual({
      kind: "gateway",
      url: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
      apiKey: "gw_streambot_test_key",
      caller: "streambot",
    });
  });

  test("routes Realtime, audio, decisions, and the SDK client through the gateway", () => {
    const access = gatewayAccess();

    expect(voiceRealtimeConnection(access, VOICE_REALTIME_MODEL)).toEqual({
      apiKey: "gw_streambot_test_key",
      url: `ws://llm-gateway.llm-gateway.svc.cluster.local:7480/openai/v1/realtime?model=${VOICE_REALTIME_MODEL}`,
    });
    expect(voiceAudioEndpoint(access)).toEqual({
      apiKey: "gw_streambot_test_key",
      baseUrl: "http://llm-gateway.llm-gateway.svc.cluster.local:7480/openai",
      headers: { "X-LLM-Caller": "streambot" },
    });
    expect(voiceDecisionsCredentials(access)).toEqual({
      gateway: {
        url: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
        apiKey: "gw_streambot_test_key",
        caller: "streambot",
      },
    });
    expect(openAiSdkOptions(access)).toEqual({
      apiKey: "gw_streambot_test_key",
      baseURL:
        "http://llm-gateway.llm-gateway.svc.cluster.local:7480/openai/v1",
      defaultHeaders: { "X-LLM-Caller": "streambot" },
    });
  });

  test("an https gateway connects Realtime over wss", () => {
    expect(
      voiceRealtimeConnection(
        {
          kind: "gateway",
          url: "https://llm-gateway.example.test",
          apiKey: "gw_key",
        },
        "gpt-realtime-2.1",
      ).url,
    ).toBe(
      "wss://llm-gateway.example.test/openai/v1/realtime?model=gpt-realtime-2.1",
    );
  });

  test("without a gateway the legacy key keeps the direct OpenAI defaults", () => {
    const access = resolveVoiceOpenAiAccess(
      loadConfig({ ...BASE_ENV, OPENAI_API_KEY: "sk-legacy" }).voice,
    );
    if (access === undefined) throw new Error("expected direct access");

    expect(access).toEqual({ kind: "direct", apiKey: "sk-legacy" });
    expect(voiceRealtimeConnection(access, VOICE_REALTIME_MODEL)).toEqual({
      apiKey: "sk-legacy",
    });
    expect(voiceAudioEndpoint(access)).toEqual({ apiKey: "sk-legacy" });
    expect(voiceDecisionsCredentials(access)).toEqual({
      openai: { apiKey: "sk-legacy" },
    });
    expect(openAiSdkOptions(access)).toEqual({ apiKey: "sk-legacy" });
  });

  test("scripts resolve the same access from the environment", () => {
    expect(requireVoiceOpenAiAccessFromEnv(GATEWAY_ENV).kind).toBe("gateway");
    expect(
      requireVoiceOpenAiAccessFromEnv({ OPENAI_API_KEY: "sk-legacy" }),
    ).toEqual({ kind: "direct", apiKey: "sk-legacy" });
    expect(() => requireVoiceOpenAiAccessFromEnv({})).toThrow(
      "LLM_GATEWAY_URL",
    );
  });
});
