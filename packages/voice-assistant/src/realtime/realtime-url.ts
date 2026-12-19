/** `session.connect` options; `url` is present only when the caller configured one. */
export function realtimeConnectOptions(
  apiKey: string,
  options: { readonly model: string; readonly url?: string | undefined },
): { apiKey: string; model: string; url?: string } {
  return options.url === undefined
    ? { apiKey, model: options.model }
    : { apiKey, model: options.model, url: options.url };
}

/**
 * The Realtime WebSocket URL behind an OpenAI-compatible HTTP base.
 *
 * `baseUrl` is the same base the audio calls take: an origin plus any route prefix in front of
 * `/v1` (for example `http://llm-gateway.llm-gateway.svc.cluster.local:7480/openai`). The scheme
 * maps `http` to `ws` and `https` to `wss`; the model always travels in the query because the
 * gateway refuses a Realtime upgrade without one.
 */
export function openAiRealtimeUrl(baseUrl: string, model: string): string {
  const url = new URL(baseUrl.trim());
  if (url.protocol === "http:") {
    url.protocol = "ws:";
  } else if (url.protocol === "https:") {
    url.protocol = "wss:";
  } else {
    throw new Error(
      `OpenAI Realtime base URL must be http or https, got ${url.protocol}`,
    );
  }
  url.pathname = `${url.pathname.replace(/\/+$/u, "")}/v1/realtime`;
  url.search = new URLSearchParams({ model }).toString();
  url.hash = "";
  return url.toString();
}
