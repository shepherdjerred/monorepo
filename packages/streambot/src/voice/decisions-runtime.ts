import {
  createLlmRuntime,
  type LlmRuntime,
  type LlmRuntimeLogger,
  type LlmRuntimeOptions,
} from "@shepherdjerred/llm-runtime";
import type { Registry } from "prom-client";
import { register } from "@shepherdjerred/streambot/observability/metrics-registry.ts";
import {
  voiceDecisionsCredentials,
  voiceOpenAiAccessKey,
  type VoiceOpenAiAccess,
} from "@shepherdjerred/streambot/voice/openai-access.ts";

/**
 * The `llm-runtime` instance behind streambot's voice Decisions router and station curators.
 * Production shares one runtime per distinct OpenAI access; tests inject their own fetch,
 * registry, or logger and always get a fresh one.
 */

export type VoiceDecisionsRuntimeFetch = NonNullable<
  LlmRuntimeOptions["fetch"]
>;

export type CreateVoiceDecisionsRuntimeOptions = {
  readonly access: VoiceOpenAiAccess;
  readonly metricsRegister?: Registry | undefined;
  readonly fetch?: VoiceDecisionsRuntimeFetch | undefined;
  readonly logger?: LlmRuntimeLogger | undefined;
};

let cachedProductionRuntime: {
  readonly accessKey: string;
  readonly runtime: LlmRuntime;
} | null = null;

export function createVoiceDecisionsRuntime(
  options: CreateVoiceDecisionsRuntimeOptions,
): LlmRuntime {
  return createLlmRuntime({
    service: "streambot",
    appName: "Streambot",
    credentials: voiceDecisionsCredentials(options.access),
    metricsRegister: options.metricsRegister ?? register,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });
}

/** The shared production runtime for an access, or none when OpenAI is not configured. */
export function voiceDecisionsRuntimeFor(
  access: VoiceOpenAiAccess | undefined,
): LlmRuntime | undefined {
  return access === undefined
    ? undefined
    : getOrCreateVoiceDecisionsRuntime({ access });
}

export function getOrCreateVoiceDecisionsRuntime(
  options: CreateVoiceDecisionsRuntimeOptions,
): LlmRuntime {
  if (
    options.fetch !== undefined ||
    options.metricsRegister !== undefined ||
    options.logger !== undefined
  ) {
    return createVoiceDecisionsRuntime(options);
  }
  const accessKey = voiceOpenAiAccessKey(options.access);
  if (cachedProductionRuntime?.accessKey === accessKey) {
    return cachedProductionRuntime.runtime;
  }
  const runtime = createVoiceDecisionsRuntime(options);
  cachedProductionRuntime = { accessKey, runtime };
  return runtime;
}
