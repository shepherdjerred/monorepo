import { normalizeReferrerDomain } from "./normalize-helpers.ts";

export type AiReferrerProviderId =
  | "chatgpt"
  | "perplexity"
  | "claude"
  | "copilot"
  | "gemini"
  | "kagi"
  | "grok"
  | "meta_ai"
  | "mistral"
  | "deepseek"
  | "poe"
  | "you";

export type AiReferrerProviderSpec = {
  readonly id: AiReferrerProviderId;
  readonly label: string;
  readonly domains: readonly string[];
  readonly utmSources: readonly string[];
};

export type AiReferrerMatchSource = "referrer" | "utm" | "both";

export type AiReferrerClassification = {
  readonly provider: AiReferrerProviderId;
  readonly label: string;
  readonly matchedBy: AiReferrerMatchSource;
};

/**
 * Single source of truth for AI assistant referral attribution.
 * Drives both in-memory classification and parameterized PostgreSQL queries.
 */
export const AI_REFERRER_PROVIDERS: readonly AiReferrerProviderSpec[] = [
  {
    id: "chatgpt",
    label: "ChatGPT",
    domains: ["chatgpt.com", "chat.openai.com"],
    utmSources: ["chatgpt.com", "chatgpt", "openai"],
  },
  {
    id: "perplexity",
    label: "Perplexity",
    domains: ["perplexity.ai"],
    utmSources: ["perplexity", "perplexity.ai"],
  },
  {
    id: "claude",
    label: "Claude",
    domains: ["claude.ai"],
    utmSources: ["claude", "claude.ai", "anthropic"],
  },
  {
    id: "copilot",
    label: "Microsoft Copilot",
    domains: ["copilot.microsoft.com"],
    utmSources: ["copilot", "copilot.microsoft.com"],
  },
  {
    id: "gemini",
    label: "Gemini",
    domains: ["gemini.google.com"],
    utmSources: ["gemini", "gemini.google.com"],
  },
  {
    id: "kagi",
    label: "Kagi",
    domains: ["kagi.com"],
    utmSources: ["kagi"],
  },
  {
    id: "grok",
    label: "Grok",
    domains: ["grok.com", "x.ai"],
    utmSources: ["grok", "grok.com", "x.ai"],
  },
  {
    id: "meta_ai",
    label: "Meta AI",
    domains: ["meta.ai"],
    utmSources: ["meta.ai", "meta_ai"],
  },
  {
    id: "mistral",
    label: "Mistral",
    domains: ["chat.mistral.ai"],
    utmSources: ["mistral", "chat.mistral.ai"],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    domains: ["chat.deepseek.com"],
    utmSources: ["deepseek", "chat.deepseek.com"],
  },
  {
    id: "poe",
    label: "Poe",
    domains: ["poe.com"],
    utmSources: ["poe", "poe.com"],
  },
  {
    id: "you",
    label: "You.com",
    domains: ["you.com"],
    utmSources: ["you.com"],
  },
];

const PROVIDER_BY_ID: ReadonlyMap<string, AiReferrerProviderSpec> = new Map(
  AI_REFERRER_PROVIDERS.map((spec) => [spec.id, spec]),
);

const UTM_TO_PROVIDER: ReadonlyMap<string, AiReferrerProviderSpec> = new Map(
  AI_REFERRER_PROVIDERS.flatMap((spec) =>
    spec.utmSources.map((utm) => [utm, spec] as const),
  ),
);

function matchDomainSpec(
  normalizedDomain: string | null,
): AiReferrerProviderSpec | null {
  if (normalizedDomain === null) return null;
  for (const spec of AI_REFERRER_PROVIDERS) {
    for (const candidate of spec.domains) {
      if (
        normalizedDomain === candidate ||
        normalizedDomain.endsWith(`.${candidate}`)
      ) {
        return spec;
      }
    }
  }
  return null;
}

function matchUtmSpec(
  rawUtmSource: string | null | undefined,
): AiReferrerProviderSpec | null {
  if (rawUtmSource === null || rawUtmSource === undefined) return null;
  const normalized = rawUtmSource.trim().toLowerCase();
  if (normalized.length === 0) return null;
  return UTM_TO_PROVIDER.get(normalized) ?? null;
}

/** Returns the human-readable display label for a canonical provider ID. */
export function getAiReferrerLabel(providerId: string): string {
  return PROVIDER_BY_ID.get(providerId)?.label ?? providerId;
}

/**
 * Classifies a pageview's `referrerDomain` and `utmSource` into a canonical AI
 * provider, or returns `null` if neither matches.
 */
export function classifyAiReferrer(
  referrerDomain: string | null | undefined,
  utmSource: string | null | undefined,
): AiReferrerClassification | null {
  const domainMatch = matchDomainSpec(normalizeReferrerDomain(referrerDomain));
  const utmMatch = matchUtmSpec(utmSource);

  if (domainMatch !== null && utmMatch !== null) {
    if (domainMatch.id === utmMatch.id) {
      return {
        provider: domainMatch.id,
        label: domainMatch.label,
        matchedBy: "both",
      };
    }
    return {
      provider: domainMatch.id,
      label: domainMatch.label,
      matchedBy: "referrer",
    };
  }
  if (domainMatch !== null) {
    return {
      provider: domainMatch.id,
      label: domainMatch.label,
      matchedBy: "referrer",
    };
  }
  if (utmMatch !== null) {
    return {
      provider: utmMatch.id,
      label: utmMatch.label,
      matchedBy: "utm",
    };
  }
  return null;
}
