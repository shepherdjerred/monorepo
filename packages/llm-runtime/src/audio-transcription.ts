import { z } from "zod";
import { LLM_CALLER_HEADER, resolveGatewayOrThrow } from "./gateway.ts";
import type { ProviderCredentials, RuntimeFetch } from "./types.ts";

const OPENAI_TRANSCRIPTIONS_URL =
  "https://api.openai.com/v1/audio/transcriptions";
export const DEFAULT_AUDIO_TRANSCRIPTION_MODEL = "gpt-4o-mini-transcribe";

const TranscriptionResponseSchema = z.object({
  text: z.string(),
});

export type AudioTranscriptionInput = Readonly<{
  audioBytes: Uint8Array<ArrayBuffer>;
  audioMimeType: string;
  filename: string;
  signal?: AbortSignal | undefined;
}>;

export type AudioTranscriptionOptions = Readonly<{
  credentials: ProviderCredentials;
  model?: string | undefined;
  endpointUrl?: string | undefined;
  fetcher?: RuntimeFetch | undefined;
}>;

export class AudioTranscriptionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AudioTranscriptionError";
  }
}

export function createAudioTranscription(options: AudioTranscriptionOptions) {
  const gateway = resolveGatewayOrThrow(
    options.credentials.gateway,
    (message) => new AudioTranscriptionError(message),
  );
  const apiKey = gateway?.apiKey ?? options.credentials.openai?.apiKey.trim();
  if (apiKey === undefined || apiKey === "") {
    throw new AudioTranscriptionError(
      "Audio transcription requires OpenAI credentials (set OPENAI_API_KEY)",
    );
  }
  const model = options.model ?? DEFAULT_AUDIO_TRANSCRIPTION_MODEL;
  const endpointUrl =
    options.endpointUrl ??
    (gateway === undefined
      ? OPENAI_TRANSCRIPTIONS_URL
      : `${gateway.url}/openai/v1/audio/transcriptions`);
  const caller = gateway?.caller;
  const fetcher: RuntimeFetch =
    options.fetcher ?? ((input, init) => globalThis.fetch(input, init));

  return async (input: AudioTranscriptionInput): Promise<{ text: string }> => {
    const formData = new FormData();
    const file = new File([input.audioBytes], input.filename, {
      type: input.audioMimeType,
    });
    formData.append("file", file);
    formData.append("model", model);
    formData.append("response_format", "json");

    const response = await fetcher(endpointUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(caller === undefined ? {} : { [LLM_CALLER_HEADER]: caller }),
      },
      body: formData,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });

    if (!response.ok) {
      const responseText = await response.text();
      const detail = responseText.trim().slice(0, 400);
      throw new AudioTranscriptionError(
        `OpenAI transcription failed (HTTP ${String(response.status)})${detail === "" ? "" : `: ${detail}`}`,
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (error: unknown) {
      throw new AudioTranscriptionError(
        "OpenAI transcription returned invalid JSON",
        { cause: error },
      );
    }

    const parsed = TranscriptionResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new AudioTranscriptionError(
        "OpenAI transcription returned an invalid response payload",
        { cause: parsed.error },
      );
    }
    return { text: parsed.data.text };
  };
}
