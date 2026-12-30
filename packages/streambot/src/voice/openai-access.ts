import {
  gatewayCredentialsFromEnv,
  providerCredentialsFromEnv,
} from "@shepherdjerred/llm-runtime/credentials";
import type { ProviderCredentials } from "@shepherdjerred/llm-runtime";
import {
  openAiRealtimeUrl,
  type VoiceAudioEndpoint,
} from "@shepherdjerred/voice-assistant";
import type { Config } from "@shepherdjerred/streambot/config/schema.ts";

/** The header `llm-gateway` reads to attribute a request to a caller. */
const LLM_CALLER_HEADER = "X-LLM-Caller";

/**
 * How streambot reaches OpenAI for every voice and station call: the Realtime turn, the
 * transcription and speech calls, and the decisions runtime. The gateway wins whenever it is
 * configured; the direct project key is the legacy path for a deployment without one.
 */
export type VoiceOpenAiAccess =
  | {
      readonly kind: "gateway";
      readonly url: string;
      readonly apiKey: string;
      readonly caller?: string | undefined;
    }
  | { readonly kind: "direct"; readonly apiKey: string };

export function resolveVoiceOpenAiAccess(
  voice: Pick<Config["voice"], "gateway" | "openAiApiKey">,
): VoiceOpenAiAccess | undefined {
  if (voice.gateway !== undefined) {
    return {
      kind: "gateway",
      url: voice.gateway.url.trim().replace(/\/+$/u, ""),
      apiKey: voice.gateway.apiKey,
      ...(voice.gateway.caller === undefined
        ? {}
        : { caller: voice.gateway.caller }),
    };
  }
  return voice.openAiApiKey === undefined
    ? undefined
    : { kind: "direct", apiKey: voice.openAiApiKey };
}

/**
 * Voice config credentials for local scripts, straight from the environment. Scripts use the
 * gateway only: a direct key is ignored, and a missing `LLM_GATEWAY_*` setting throws.
 */
export function voiceCredentialsFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Pick<Config["voice"], "gateway"> {
  return gatewayCredentialsFromEnv(env);
}

/**
 * The station curators' access, billed to their own key. They run in the service, so they use
 * the same routes as the voice config that `loadConfig` reads.
 */
export function curatorOpenAiAccess(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): VoiceOpenAiAccess | undefined {
  const { gateway } = providerCredentialsFromEnv(env, {
    workload: "streambot-curators",
  });
  return resolveVoiceOpenAiAccess({ gateway });
}

/** The same script credentials, resolved for the audio and SDK clients. */
export function requireVoiceOpenAiAccessFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): VoiceOpenAiAccess {
  const access = resolveVoiceOpenAiAccess(voiceCredentialsFromEnv(env));
  if (access === undefined) {
    throw new Error("Set LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY");
  }
  return access;
}

function gatewayOpenAiBaseUrl(gatewayUrl: string): string {
  return `${gatewayUrl}/openai`;
}

function callerHeaders(
  access: VoiceOpenAiAccess,
): Record<string, string> | undefined {
  return access.kind === "gateway" && access.caller !== undefined
    ? { [LLM_CALLER_HEADER]: access.caller }
    : undefined;
}

/** `session.connect` target: the gateway's Realtime route, or the SDK's own OpenAI default. */
export function voiceRealtimeConnection(
  access: VoiceOpenAiAccess | undefined,
  model: string,
): { readonly apiKey: string | undefined; readonly url?: string } {
  if (access === undefined) return { apiKey: undefined };
  return access.kind === "gateway"
    ? {
        apiKey: access.apiKey,
        url: openAiRealtimeUrl(gatewayOpenAiBaseUrl(access.url), model),
      }
    : { apiKey: access.apiKey };
}

/** Bearer key, base URL, and caller attribution for the transcription and speech calls. */
export function voiceAudioEndpoint(
  access: VoiceOpenAiAccess,
): VoiceAudioEndpoint & { readonly apiKey: string } {
  if (access.kind === "direct") return { apiKey: access.apiKey };
  const headers = callerHeaders(access);
  return {
    apiKey: access.apiKey,
    baseUrl: gatewayOpenAiBaseUrl(access.url),
    ...(headers === undefined ? {} : { headers }),
  };
}

/** Options for the official `openai` SDK client (the offline corpus generator). */
export function openAiSdkOptions(access: VoiceOpenAiAccess): {
  readonly apiKey: string;
  readonly baseURL?: string;
  readonly defaultHeaders?: Record<string, string>;
} {
  if (access.kind === "direct") return { apiKey: access.apiKey };
  const headers = callerHeaders(access);
  return {
    apiKey: access.apiKey,
    baseURL: `${gatewayOpenAiBaseUrl(access.url)}/v1`,
    ...(headers === undefined ? {} : { defaultHeaders: headers }),
  };
}

/** Credentials for `@shepherdjerred/llm-runtime`, which routes OpenAI through the gateway itself. */
export function voiceDecisionsCredentials(
  access: VoiceOpenAiAccess,
): ProviderCredentials {
  if (access.kind !== "gateway") {
    throw new Error(
      "Voice decisions require LLM gateway credentials (set LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY)",
    );
  }
  return {
    gateway: {
      url: access.url,
      apiKey: access.apiKey,
      ...(access.caller === undefined ? {} : { caller: access.caller }),
    },
  };
}

/** Stable identity for caching one runtime per distinct access. */
export function voiceOpenAiAccessKey(access: VoiceOpenAiAccess): string {
  return access.kind === "gateway"
    ? `gateway\u0000${access.url}\u0000${access.caller ?? ""}\u0000${access.apiKey}`
    : `direct\u0000${access.apiKey}`;
}
