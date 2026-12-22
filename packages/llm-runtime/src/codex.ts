/**
 * Configuration for the Codex SDK, against either the in-cluster LLM gateway
 * or OpenAI directly.
 *
 * The catalog's native route id IS the OpenAI API model name, so the model is
 * passed through unchanged on both routes; the gateway proxies `/openai/v1/*`
 * to OpenAI verbatim.
 *
 * Through the gateway, Codex gets a custom Responses-API model provider rather
 * than `openai_base_url`. The built-in `openai` provider first tries a
 * WebSocket upgrade on `/responses` and retries it several times before it
 * falls back to HTTP streaming; the gateway serves WebSockets only for
 * Realtime, so every turn would pay for those failed attempts. A custom
 * provider streams over HTTP from the first request and, unlike the built-in
 * one, can send the gateway's attribution headers. Codex reads the provider's
 * key from `CODEX_API_KEY`, the variable the SDK sets from `apiKey`, so the
 * virtual key reaches the CLI the same way a native key does.
 *
 * Directly against OpenAI no `baseUrl` is set, so the SDK is free to follow its
 * own default if OpenAI ever moves it.
 */
import { requireNativeRoute } from "@shepherdjerred/llm-models";
import { z } from "zod";
import { LLM_CALLER_HEADER, resolveGatewayConfig } from "./gateway.ts";
import type { GatewayCredentials } from "./types.ts";

/** The Codex `model_provider` id used for gateway-routed turns. */
export const CODEX_GATEWAY_PROVIDER_ID = "llm-gateway";

/** The variable the Codex SDK writes `apiKey` to, and the CLI reads. */
const CODEX_API_KEY_ENV = "CODEX_API_KEY";

type CodexConfigValue =
  | string
  | number
  | boolean
  | CodexConfigValue[]
  | CodexConfigObject;
type CodexConfigObject = { [key: string]: CodexConfigValue };

export type CodexConfig = {
  catalogModelId: string;
  routeModelId: string;
  codexOptions: {
    apiKey: string;
    env?: Record<string, string>;
    config?: CodexConfigObject;
  };
};

/** Gateway trace attribution beyond the virtual key's own caller name. */
export type CodexGatewayAttribution = {
  /** `X-LLM-Host`: the machine or pod running Codex. */
  host?: string | undefined;
  /** `X-LLM-Workload`: the job the turn bills to, when one key serves many. */
  workload?: string | undefined;
};

/** Exactly one credential: a native OpenAI key, or the LLM gateway. */
export type CodexCredentialInput =
  | { apiKey: string; gateway?: undefined }
  | {
      gateway: GatewayCredentials;
      attribution?: CodexGatewayAttribution | undefined;
      apiKey?: undefined;
    };

function routeFor(modelId: string): string {
  const route = requireNativeRoute(modelId, "language");
  if (route.provider !== "openai") {
    throw new Error(
      `Codex requires an OpenAI model; ${modelId} routes to ${route.provider}`,
    );
  }
  return route.modelId;
}

function gatewayHeaders(
  caller: string | undefined,
  attribution: CodexGatewayAttribution | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (caller !== undefined) headers[LLM_CALLER_HEADER] = caller;
  const host = attribution?.host?.trim();
  if (host !== undefined && host !== "") headers["X-LLM-Host"] = host;
  const workload = attribution?.workload?.trim();
  if (workload !== undefined && workload !== "")
    headers["X-LLM-Workload"] = workload;
  return headers;
}

type ResolvedCredential =
  | { kind: "native"; apiKey: string }
  | {
      kind: "gateway";
      url: string;
      apiKey: string;
      headers: Record<string, string>;
    };

function resolveCredential(input: CodexCredentialInput): ResolvedCredential {
  if (input.gateway === undefined) {
    if (input.apiKey.trim() === "") {
      throw new Error("OpenAI API key must not be empty");
    }
    return { kind: "native", apiKey: input.apiKey };
  }
  const gateway = resolveGatewayConfig(input.gateway);
  if (gateway === undefined) {
    throw new Error("LLM gateway credentials are required");
  }
  return {
    kind: "gateway",
    url: gateway.url,
    apiKey: gateway.apiKey,
    headers: gatewayHeaders(gateway.caller, input.attribution),
  };
}

export function createCodexConfig(
  input: CodexCredentialInput & {
    modelId: string;
    env?: Record<string, string>;
  },
): CodexConfig {
  const credential = resolveCredential(input);
  const routeModelId = routeFor(input.modelId);
  const env = input.env === undefined ? {} : { env: input.env };
  if (credential.kind === "native") {
    return {
      catalogModelId: input.modelId,
      routeModelId,
      codexOptions: { apiKey: credential.apiKey, ...env },
    };
  }
  return {
    catalogModelId: input.modelId,
    routeModelId,
    codexOptions: {
      apiKey: credential.apiKey,
      ...env,
      config: {
        model_provider: CODEX_GATEWAY_PROVIDER_ID,
        model_providers: {
          [CODEX_GATEWAY_PROVIDER_ID]: {
            name: CODEX_GATEWAY_PROVIDER_ID,
            base_url: `${credential.url}/openai/v1`,
            env_key: CODEX_API_KEY_ENV,
            wire_api: "responses",
            http_headers: credential.headers,
          },
        },
      },
    },
  };
}

/** Check the credential and catalog model before starting a coding turn. */
export async function checkCodexModelAccess(
  input: CodexCredentialInput & { modelId: string },
  request: typeof fetch = fetch,
): Promise<void> {
  const credential = resolveCredential(input);
  const routeModelId = routeFor(input.modelId);
  const viaGateway = credential.kind === "gateway";
  const base = viaGateway
    ? `${credential.url}/openai/v1`
    : "https://api.openai.com/v1";
  const response = await request(
    `${base}/models/${encodeURIComponent(routeModelId)}`,
    {
      headers: {
        Authorization: `Bearer ${credential.apiKey}`,
        ...(viaGateway ? credential.headers : {}),
      },
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) {
    // Provider error bodies can echo credentials; expose only the HTTP status.
    throw new Error(
      viaGateway
        ? `OpenAI model access through the LLM gateway failed (HTTP ${String(response.status)}). Codex needs a gateway virtual key that allows the configured model.`
        : `OpenAI model access failed (HTTP ${String(response.status)}). Codex needs a native OpenAI credential with access to the configured model.`,
    );
  }
  const model = z.object({ id: z.string() }).parse(await response.json());
  if (model.id !== routeModelId)
    throw new Error("OpenAI returned a different model");
}
