import { afterEach, describe, expect, test } from "vitest";
import { rm } from "node:fs/promises";
import { resolveVoiceCredential } from "#src/voice-assistant/runtime.ts";

const credentialFile = `/tmp/scout-voice-credential-${crypto.randomUUID()}`;

afterEach(async () => {
  await rm(credentialFile, { force: true });
});

describe("resolveVoiceCredential", () => {
  test("goes through the LLM gateway with a voice caller tag when the pod has a virtual key", async () => {
    await Bun.write(credentialFile, "sk-projected");
    expect(
      await resolveVoiceCredential(
        {
          openAiApiKey: "sk-direct",
          openAiApiKeyFile: credentialFile,
          assetsDir: "/tmp/voice",
          kwsRuntime: "wasm",
        },
        {
          url: "http://llm-gateway.test:7480/",
          apiKey: "scout-virtual-key",
          caller: "scout-beta",
        },
      ),
    ).toEqual({
      apiKey: "scout-virtual-key",
      baseUrl: "http://llm-gateway.test:7480/openai",
      headers: { "X-LLM-Caller": "scout-beta-voice" },
    });
  });

  test("observes a Secret file that appears after the process starts", async () => {
    const config = {
      openAiApiKeyFile: credentialFile,
      assetsDir: "/tmp/voice",
      kwsRuntime: "wasm" as const,
    };

    expect(await resolveVoiceCredential(config, undefined)).toBeUndefined();
    await Bun.write(credentialFile, "sk-projected\n");
    expect(await resolveVoiceCredential(config, undefined)).toEqual({
      apiKey: "sk-projected",
    });
  });

  test("prefers the direct development credential without a gateway", async () => {
    await Bun.write(credentialFile, "sk-projected");
    expect(
      await resolveVoiceCredential(
        {
          openAiApiKey: "sk-direct",
          openAiApiKeyFile: credentialFile,
          assetsDir: "/tmp/voice",
          kwsRuntime: "native",
        },
        undefined,
      ),
    ).toEqual({ apiKey: "sk-direct" });
  });
});
