import { describe, expect, test } from "vitest";
import {
  openAiRealtimeUrl,
  realtimeConnectOptions,
} from "@shepherdjerred/voice-assistant";

describe("openAiRealtimeUrl", () => {
  test("maps an in-cluster http gateway base to a ws Realtime route", () => {
    expect(
      openAiRealtimeUrl(
        "http://llm-gateway.llm-gateway.svc.cluster.local:7480/openai",
        "gpt-realtime-2.1",
      ),
    ).toBe(
      "ws://llm-gateway.llm-gateway.svc.cluster.local:7480/openai/v1/realtime?model=gpt-realtime-2.1",
    );
  });

  test("maps https to wss and tolerates a trailing slash", () => {
    expect(
      openAiRealtimeUrl(
        "https://llm-gateway.example.test/openai/",
        "gpt-realtime-2.1",
      ),
    ).toBe(
      "wss://llm-gateway.example.test/openai/v1/realtime?model=gpt-realtime-2.1",
    );
  });

  test("encodes the model as a query parameter", () => {
    expect(
      openAiRealtimeUrl("https://api.openai.com", "gpt realtime&x=1"),
    ).toBe("wss://api.openai.com/v1/realtime?model=gpt+realtime%26x%3D1");
  });

  test("rejects a non-http base", () => {
    expect(() => openAiRealtimeUrl("ftp://gateway/openai", "m")).toThrow(
      /must be http or https/u,
    );
  });
});

describe("realtimeConnectOptions", () => {
  test("omits url unless one is configured", () => {
    expect(realtimeConnectOptions("k", { model: "m" })).toEqual({
      apiKey: "k",
      model: "m",
    });
    expect(
      realtimeConnectOptions("k", {
        model: "m",
        url: "ws://gw/openai/v1/realtime?model=m",
      }),
    ).toEqual({
      apiKey: "k",
      model: "m",
      url: "ws://gw/openai/v1/realtime?model=m",
    });
  });
});
