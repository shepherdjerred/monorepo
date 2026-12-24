import { APICallError } from "ai";
import { z } from "zod";
import type { RuntimeFetch } from "./types.ts";

/**
 * The gateway refused a model or provider that the workload's key does not
 * allow. Trying again, or trying another key, cannot help: the allowed models
 * are declared in `packages/llm-policy`.
 */
export class GatewayDenialError extends APICallError {
  constructor(
    readonly workload: string,
    readonly model: string,
    detail: string,
    url = "llm-gateway",
  ) {
    super({
      message: `LLM gateway key "${workload}" does not allow model "${model}" (${detail}). Allowed models are declared in packages/llm-policy/src/virtual-keys-desired-state.json.`,
      url,
      requestBodyValues: {},
      statusCode: 403,
      isRetryable: false,
    });
  }
}

/** The wording of `check_key_permissions` in `packages/llm-gateway/src/policy.rs`. */
const DENIAL =
  /virtual key '(?<workload>[^']+)' is not permitted to use (?<kind>model|provider) '(?<target>[^']+)'/u;

/** Find a denial in a gateway response body or message. */
export function gatewayDenialIn(
  text: string,
  model: string,
  url?: string,
): GatewayDenialError | undefined {
  const match = DENIAL.exec(text);
  const { workload, kind, target } = match?.groups ?? {};
  if (match === null || workload === undefined || target === undefined) {
    return undefined;
  }
  return new GatewayDenialError(
    workload,
    kind === "model" ? target : model,
    match[0],
    url,
  );
}

/** The same for an error or any of its causes, however a client wrapped it. */
export function gatewayDenialFrom(
  error: unknown,
  model = "unknown",
): GatewayDenialError | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !seen.has(current)) {
    if (current instanceof GatewayDenialError) return current;
    const denial = gatewayDenialIn(current.message, model);
    if (denial !== undefined) return denial;
    seen.add(current);
    current = current.cause;
  }
  return undefined;
}

const ModelBodySchema = z.object({ model: z.string() });

/** Google names the model in the path; the others name it in the JSON body. */
function requestedModel(url: string, init: RequestInit | undefined): string {
  if (typeof init?.body === "string") {
    try {
      const body = ModelBodySchema.safeParse(JSON.parse(init.body));
      if (body.success) return body.data.model;
    } catch {
      // Not JSON, so only the path can name a model.
    }
  }
  return /\/models\/([^:/?]+)/u.exec(url)?.[1] ?? "unknown";
}

/**
 * Turn the gateway's refusal into a {@link GatewayDenialError}. The provider
 * SDKs read only their own provider's error shape, so for Anthropic and Google
 * the caller would otherwise see just "Forbidden".
 */
export function rejectGatewayDenials(fetcher: RuntimeFetch): RuntimeFetch {
  return async (input, init) => {
    const response = await fetcher(input, init);
    if (response.status !== 403) return response;
    const url = input instanceof Request ? input.url : input.toString();
    const denial = gatewayDenialIn(
      await response.clone().text(),
      requestedModel(url, init),
      url,
    );
    if (denial !== undefined) throw denial;
    return response;
  };
}
