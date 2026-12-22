import type { ArchivedSpanIndexRow } from "@shepherdjerred/llm-observability/llm-traces";

/**
 * Legacy S3 subtrees under `llm/` that store raw non-v1 payloads (for example
 * OpenRouter Broadcast OTLP webhook dumps) rather than v1 llm-archive envelopes.
 */
const NON_V1_ARCHIVE_SERVICES = new Set(["openrouter-broadcast"]);

const DIRECT_PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  openai: "openai",
  codex_sdk: "openai",
  anthropic: "anthropic",
  claude_code_cli: "anthropic",
  claude_code_sdk: "anthropic",
  google: "google",
  gemini: "google",
  groq: "groq",
  xai: "xai",
  meta: "meta",
  moonshot: "moonshot",
};

const MODEL_PREFIX_PROVIDERS: Readonly<Record<string, string>> = {
  openai: "openai",
  anthropic: "anthropic",
  google: "google",
  models: "google",
  groq: "groq",
  "x-ai": "xai",
  xai: "xai",
  "meta-llama": "meta",
  meta: "meta",
  moonshotai: "moonshot",
  moonshot: "moonshot",
};

export function isLegacyV1Service(service: string): boolean {
  return !NON_V1_ARCHIVE_SERVICES.has(service);
}

function splitModelPrefix(model: string | null): {
  providerFromPrefix: string | null;
  normalizedModel: string | null;
} {
  if (model === null) {
    return { providerFromPrefix: null, normalizedModel: null };
  }
  const trimmed = model.trim();
  if (trimmed === "") {
    return { providerFromPrefix: null, normalizedModel: null };
  }
  const slashIndex = trimmed.indexOf("/");
  if (slashIndex > 0) {
    const prefix = trimmed.slice(0, slashIndex).toLowerCase();
    const mapped = MODEL_PREFIX_PROVIDERS[prefix];
    if (mapped !== undefined) {
      const bare = trimmed.slice(slashIndex + 1).trim();
      return {
        providerFromPrefix: mapped,
        normalizedModel: bare === "" ? trimmed : bare,
      };
    }
  }
  return { providerFromPrefix: null, normalizedModel: trimmed };
}

function inferProviderFromBareModel(model: string | null): string | null {
  if (model === null) return null;
  const lower = model.toLowerCase();
  if (
    lower.startsWith("gpt-") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3") ||
    lower.startsWith("o4") ||
    lower.startsWith("text-embedding-") ||
    lower.startsWith("omni-moderation-")
  ) {
    return "openai";
  }
  if (lower.startsWith("claude-")) return "anthropic";
  if (lower.startsWith("gemini-")) return "google";
  if (lower.startsWith("grok-")) return "xai";
  if (lower.startsWith("muse-")) return "meta";
  if (lower.startsWith("kimi-")) return "moonshot";
  return null;
}

/**
 * Normalize legacy archive provider aliases and OpenRouter/Google model prefixes
 * into canonical `llm-gateway` provider and model identifiers.
 */
export function normalizeLegacyRowForGateway(
  row: ArchivedSpanIndexRow,
): ArchivedSpanIndexRow {
  const req = splitModelPrefix(row.requestModel);
  const res = splitModelPrefix(row.responseModel);
  const rawProvider = row.provider.trim().toLowerCase();

  let provider = DIRECT_PROVIDER_ALIASES[rawProvider];
  if (
    provider === undefined &&
    (rawProvider === "openrouter" || rawProvider === "unknown")
  ) {
    provider =
      res.providerFromPrefix ??
      req.providerFromPrefix ??
      inferProviderFromBareModel(res.normalizedModel) ??
      inferProviderFromBareModel(req.normalizedModel) ??
      undefined;
  }

  if (provider === undefined) {
    throw new Error(
      `Cannot map legacy archive provider "${row.provider}" (requestModel=${String(row.requestModel)}, responseModel=${String(row.responseModel)}) for ${row.s3Key}`,
    );
  }

  return {
    ...row,
    provider,
    requestModel: req.normalizedModel,
    responseModel: res.normalizedModel,
  };
}
