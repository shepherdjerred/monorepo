import { z } from "zod";
import { gatewayBudgetExceededIn } from "./gateway-denial.ts";
import { gatewayAttributionHeaders, resolveGatewayOrThrow } from "./gateway.ts";
import type { ProviderCredentials, RuntimeFetch } from "./types.ts";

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
  if (gateway === undefined) {
    throw new AudioTranscriptionError(
      "Audio transcription requires LLM gateway credentials (set LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY)",
    );
  }
  const apiKey = gateway.apiKey;
  const model = options.model ?? DEFAULT_AUDIO_TRANSCRIPTION_MODEL;
  const endpointUrl =
    options.endpointUrl ?? `${gateway.url}/openai/v1/audio/transcriptions`;
  const attribution = gatewayAttributionHeaders(gateway);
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
        ...attribution,
      },
      body: formData,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });

    if (!response.ok) {
      const responseText = await response.text();
      const budget =
        response.status === 429
          ? gatewayBudgetExceededIn(responseText, {
              url: endpointUrl,
              retryAfter: response.headers.get("retry-after") ?? undefined,
            })
          : undefined;
      const detail = responseText.trim().slice(0, 400);
      throw new AudioTranscriptionError(
        `OpenAI transcription failed (HTTP ${String(response.status)})${detail === "" ? "" : `: ${detail}`}`,
        budget === undefined ? undefined : { cause: budget },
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
