import { shellQuote } from "#modules/llm/traces/curl.ts";

/**
 * How to use a key. The secret is never known here, so each snippet reads it
 * from the environment. Apps use `llm-runtime`, so there is no SDK snippet.
 */
export const SNIPPET_KINDS = [
  { value: "env", label: "llm-runtime" },
  { value: "curl", label: "curl" },
] as const;
export type SnippetKind = (typeof SNIPPET_KINDS)[number]["value"];

export function buildSnippet(
  kind: SnippetKind,
  key: { readonly workload: string; readonly model: string },
): string {
  switch (kind) {
    case "env":
      return [
        "LLM_GATEWAY_URL=<gateway address>",
        "LLM_GATEWAY_API_KEY=<secret>",
        `LLM_GATEWAY_CALLER=${shellQuote(key.workload)}`,
      ].join("\n");
    case "curl":
      return [
        'curl "$LLM_GATEWAY_URL/v1/chat/completions"',
        '  -H "authorization: Bearer $LLM_GATEWAY_API_KEY"',
        `  -H ${shellQuote(`x-llm-caller: ${key.workload}`)}`,
        "  -H 'content-type: application/json'",
        `  -d ${shellQuote(
          JSON.stringify({
            model: key.model,
            messages: [{ role: "user", content: "Hello" }],
          }),
        )}`,
      ].join(" \\\n");
  }
}
