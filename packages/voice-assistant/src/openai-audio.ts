import { z } from "zod";
import { encodePcm16MonoWave } from "./audio/wave-io.ts";

/** The models the direct audio calls name; spend accounting prices them. */
export const VOICE_TRANSCRIPTION_MODEL = "gpt-4o-transcribe";
export const VOICE_SPEECH_MODEL = "gpt-4o-mini-tts";
/** `synthesizeVoiceAnswer` answers raw 24 kHz mono 16-bit PCM. */
export const VOICE_SPEECH_SAMPLE_RATE = 24_000;

const TranscriptionResponseSchema = z.looseObject({ text: z.string() });
const OpenAiErrorResponseSchema = z.looseObject({
  error: z
    .looseObject({
      message: z.string().optional(),
      code: z.string().optional(),
      type: z.string().optional(),
    })
    .optional(),
});
type VoiceAudioFetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** Direct OpenAI; a gateway caller passes its own OpenAI-compatible base instead. */
const OPENAI_API_BASE_URL = "https://api.openai.com";

/**
 * Where the audio calls go and what they carry beyond the bearer key. `baseUrl` is the origin
 * plus any route prefix in front of `/v1` (for example `http://llm-gateway:7480/openai`);
 * `headers` carries caller attribution such as `X-LLM-Caller`.
 */
export type VoiceAudioEndpoint = {
  readonly baseUrl?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
};

function voiceAudioUrl(
  baseUrl: string | undefined,
  path: "audio/transcriptions" | "audio/speech",
): string {
  const base = (baseUrl ?? OPENAI_API_BASE_URL).trim().replace(/\/+$/u, "");
  return `${base}/v1/${path}`;
}

/**
 * The marker alone, except when the LLM gateway refuses a model that the key
 * does not allow: only its message names the key and the model.
 */
function failureDetail(
  marker: string | undefined,
  message: string | undefined,
): string {
  if (marker === undefined) return "";
  return marker === "forbidden" && message !== undefined
    ? ` (${marker}): ${message}`
    : ` (${marker})`;
}

async function requireOk(
  response: Response,
  operation: string,
): Promise<Response> {
  if (!response.ok) {
    const parsed = OpenAiErrorResponseSchema.safeParse(
      await response
        .clone()
        .json()
        .catch(() => null),
    );
    const providerError = parsed.success ? parsed.data.error : undefined;
    const marker = providerError?.code ?? providerError?.type;
    const cause =
      providerError?.message === undefined
        ? undefined
        : new Error(providerError.message);
    const error = new Error(
      `${operation} failed with HTTP ${response.status.toString()}${failureDetail(marker, providerError?.message)}`,
      cause === undefined ? undefined : { cause },
    );
    if (providerError?.code !== undefined) {
      Object.assign(error, { code: providerError.code });
    }
    if (providerError?.type !== undefined) {
      Object.assign(error, { type: providerError.type });
    }
    throw error;
  }
  return response;
}

export async function transcribeVoiceQuestion(
  input: VoiceAudioEndpoint & {
    apiKey: string;
    pcm16k: Float32Array;
    signal: AbortSignal;
    fetcher?: VoiceAudioFetcher;
  },
): Promise<string> {
  const body = new FormData();
  body.set("model", VOICE_TRANSCRIPTION_MODEL);
  body.set("language", "en");
  body.set(
    "file",
    new Blob([encodePcm16MonoWave(input.pcm16k, 16_000)], {
      type: "audio/wav",
    }),
    "question.wav",
  );
  const response = await requireOk(
    await (input.fetcher ?? fetch)(
      voiceAudioUrl(input.baseUrl, "audio/transcriptions"),
      {
        method: "POST",
        headers: { ...input.headers, Authorization: `Bearer ${input.apiKey}` },
        body,
        signal: input.signal,
      },
    ),
    "Voice transcription",
  );
  return TranscriptionResponseSchema.parse(await response.json()).text;
}

export async function synthesizeVoiceAnswer(
  input: VoiceAudioEndpoint & {
    apiKey: string;
    text: string;
    signal: AbortSignal;
    fetcher?: VoiceAudioFetcher;
  },
): Promise<Uint8Array> {
  const response = await requireOk(
    await (input.fetcher ?? fetch)(
      voiceAudioUrl(input.baseUrl, "audio/speech"),
      {
        method: "POST",
        headers: {
          ...input.headers,
          Authorization: `Bearer ${input.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: VOICE_SPEECH_MODEL,
          voice: "marin",
          input: input.text,
          response_format: "pcm",
        }),
        signal: input.signal,
      },
    ),
    "Voice synthesis",
  );
  return new Uint8Array(await response.arrayBuffer());
}
