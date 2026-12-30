import { describe, expect, test, vi } from "vitest";
import {
  AudioTranscriptionError,
  createAudioTranscription,
  DEFAULT_AUDIO_TRANSCRIPTION_MODEL,
} from "#src/index.ts";

const credentials = {
  gateway: { url: "https://llm-gateway.test", apiKey: "gw_test" },
};

describe("audio transcription transport", () => {
  test("posts multipart audio to OpenAI and returns parsed text", async () => {
    let capturedUrl: Parameters<typeof fetch>[0] | undefined;
    let capturedInit: Parameters<typeof fetch>[1] | undefined;
    const fetcher = vi.fn(
      async (
        url: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        capturedUrl = url;
        capturedInit = init;
        return Response.json({ text: "hello world" });
      },
    );

    const transcribe = createAudioTranscription({ credentials, fetcher });
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const result = await transcribe({
      audioBytes: bytes,
      audioMimeType: "audio/mp4",
      filename: "voice-note.m4a",
    });

    expect(result).toEqual({ text: "hello world" });
    expect(capturedUrl).toBe(
      "https://llm-gateway.test/openai/v1/audio/transcriptions",
    );
    expect(capturedInit?.method).toBe("POST");
    expect(capturedInit?.headers).toEqual({
      Authorization: "Bearer gw_test",
    });
    const body = capturedInit?.body;
    expect(body).toBeInstanceOf(FormData);
    if (!(body instanceof FormData)) {
      throw new TypeError("Expected FormData body");
    }
    expect(DEFAULT_AUDIO_TRANSCRIPTION_MODEL).toBe("gpt-transcribe");
    expect(body.get("model")).toBe(DEFAULT_AUDIO_TRANSCRIPTION_MODEL);
    expect(body.get("response_format")).toBe("json");
    const file = body.get("file");
    expect(file).toBeInstanceOf(File);
    if (!(file instanceof File)) {
      throw new TypeError("Expected File entry");
    }
    expect(file.name).toBe("voice-note.m4a");
  });

  test("requires configured LLM gateway credentials", () => {
    expect(() => createAudioTranscription({ credentials: {} })).toThrow(
      /LLM_GATEWAY_URL/,
    );
    expect(() =>
      createAudioTranscription({
        credentials: {
          gateway: { url: "https://llm-gateway.test", apiKey: "   " },
        },
      }),
    ).toThrow(AudioTranscriptionError);
  });

  test("surfaces HTTP errors with status and detail", async () => {
    const transcribe = createAudioTranscription({
      credentials,
      fetcher: async () => new Response("rate limit exceeded", { status: 429 }),
    });
    await expect(
      transcribe({
        audioBytes: new Uint8Array([1]),
        audioMimeType: "audio/mp4",
        filename: "note.m4a",
      }),
    ).rejects.toThrow(
      "OpenAI transcription failed (HTTP 429): rate limit exceeded",
    );
  });

  test("rejects malformed JSON and invalid payloads", async () => {
    const badJson = createAudioTranscription({
      credentials,
      fetcher: async () => new Response("not-json"),
    });
    await expect(
      badJson({
        audioBytes: new Uint8Array([1]),
        audioMimeType: "audio/mp4",
        filename: "note.m4a",
      }),
    ).rejects.toThrow("OpenAI transcription returned invalid JSON");

    const badPayload = createAudioTranscription({
      credentials,
      fetcher: async () => Response.json({ wrong: 123 }),
    });
    await expect(
      badPayload({
        audioBytes: new Uint8Array([1]),
        audioMimeType: "audio/mp4",
        filename: "note.m4a",
      }),
    ).rejects.toThrow(
      "OpenAI transcription returned an invalid response payload",
    );
  });
});
