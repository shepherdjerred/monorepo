import type { LlmRuntime } from "./runtime.ts";

export type WebSearchUserLocation = {
  readonly type: "approximate";
  readonly country?: string | undefined;
  readonly city?: string | undefined;
  readonly region?: string | undefined;
  readonly timezone?: string | undefined;
};

export type WebSearchToolOptions = {
  readonly userLocation?: WebSearchUserLocation | undefined;
};

function normalizeUserLocation(location: WebSearchUserLocation): {
  type: "approximate";
  country?: string;
  city?: string;
  region?: string;
  timezone?: string;
} {
  return {
    type: location.type,
    ...(location.country === undefined ? {} : { country: location.country }),
    ...(location.city === undefined ? {} : { city: location.city }),
    ...(location.region === undefined ? {} : { region: location.region }),
    ...(location.timezone === undefined ? {} : { timezone: location.timezone }),
  };
}

/**
 * The provider's own server-side web search, for whichever provider serves the
 * given model.
 *
 * The first-party tools are provider-executed: each provider runs the search
 * and returns results itself, so no local `execute` callback is needed.
 *
 * `maxUses` is honoured only by Anthropic, which is the only one of the three
 * that accepts a cap. OpenAI and Google decide how many searches to run
 * themselves, so a caller relying on the cap to bound spend should also bound
 * it with the project's rate limit.
 */
// The return type is deliberately inferred. Each provider's tool carries its
// own input/output schemas, and widening them to `ToolSet[string]` collapses
// the input schema to `never` — the tool then type-checks nowhere useful.
export function webSearchTool(
  runtime: LlmRuntime,
  modelId: string,
  maxUses: number,
  options?: WebSearchToolOptions,
) {
  const { provider, client } = runtime.providerFor(modelId);
  switch (provider) {
    case "openai": {
      return client.tools.webSearch(
        options?.userLocation === undefined
          ? {}
          : { userLocation: normalizeUserLocation(options.userLocation) },
      );
    }
    case "anthropic": {
      return client.tools.webSearch_20260318({ maxUses });
    }
    case "google": {
      return client.tools.googleSearch({});
    }
  }
}

/**
 * Anthropic's server-side web fetch tool, allowing Claude to fetch and read
 * full web pages or PDFs directly. Returns `undefined` for non-Anthropic
 * models so callers can conditionally attach it.
 */
export function webFetchTool(
  runtime: LlmRuntime,
  modelId: string,
  maxUses = 5,
) {
  const { provider, client } = runtime.providerFor(modelId);
  return provider === "anthropic"
    ? client.tools.webFetch_20260318({ maxUses })
    : undefined;
}

/**
 * Google's server-side URL context tool, allowing Gemini to inspect URLs
 * referenced in prompts or searches directly. Returns `undefined` for
 * non-Google models so callers can conditionally attach it.
 */
export function urlContextTool(runtime: LlmRuntime, modelId: string) {
  const { provider, client } = runtime.providerFor(modelId);
  return provider === "google" ? client.tools.urlContext({}) : undefined;
}
