import { z } from "zod";

export type JsonObject = Record<string, unknown>;

export const ASTRA = "gpt-6.3-astra";
export const ASTRA_DOCS =
  "https://developers.openai.com/api/docs/models/gpt-6.3-astra";
export const GOOGLE_LIFECYCLE = "https://aistudio.google.com/docs/deprecations";

/** Exact Gemini API migrations that numeric tier comparison cannot recover. */
export const googleSuccessors = new Map([
  ["gemini-4-argon", "gemini-4-carbon"],
  ["gemini-2.5-flash-image", "gemini-3.1-flash-lite-image"],
  ["gemini-3.1-flash-image-preview", "gemini-nano-banana-3"],
  ["gemini-3.1-flash-image", "gemini-nano-banana-3"],
  ["gemini-3-pro-image-preview", "gemini-3-pro-image"],
]);

export const vendors = {
  openai: {
    modelsDev: "openai",
    liteLlm: "openai",
    docs: "https://developers.openai.com/api/docs/models/all",
  },
  anthropic: {
    modelsDev: "anthropic",
    liteLlm: "anthropic",
    docs: "https://platform.claude.com/docs/en/models/overview",
  },
  google: {
    modelsDev: "google",
    liteLlm: "gemini",
    docs: "https://ai.google.dev/gemini-api/docs/models",
  },
  moonshot: {
    modelsDev: "moonshotai",
    liteLlm: "moonshot",
    docs: "https://platform.moonshot.ai/docs/guide/start-using-kimi-api",
  },
  xai: {
    modelsDev: "xai",
    liteLlm: "xai",
    docs: "https://docs.x.ai/developers/models",
  },
  meta: {
    modelsDev: "meta",
    liteLlm: "meta",
    docs: "https://dev.meta.ai/docs",
  },
  groq: {
    modelsDev: "groq",
    liteLlm: "groq",
    docs: "https://console.groq.com/docs/models",
  },
} as const;

export type Provider = keyof typeof vendors;

export const ProviderSchema = z.enum([
  "openai",
  "anthropic",
  "google",
  "moonshot",
  "xai",
  "meta",
  "groq",
]);

export type Lineage = {
  tier: string;
  major: number;
  minor: number;
  pinned: boolean;
};
export type TrackedTier = { id: string; version: Lineage; preview: boolean };
export type Candidate = { id: string; version: Lineage; row: JsonObject };

const lineageRules: Readonly<Record<Provider, readonly RegExp[]>> = {
  openai: [
    /^gpt-(?<major>\d+)(?:\.(?<minor>\d+))?-(?<tier>astra|sol|terra|luna|mini|nano|pro|codex)(?<pin>-\d{4}-\d{2}-\d{2}|-preview)?$/u,
    /^gpt-(?<major>\d+)(?:\.(?<minor>\d+))?(?<pin>-\d{4}-\d{2}-\d{2}|-preview)?$/u,
  ],
  anthropic: [
    /^claude-(?<tier>fable|opus|sonnet|haiku)-(?<major>\d+)(?:-(?<minor>\d{1,2}))?(?<pin>-\d{8}|-preview)?$/u,
  ],
  google: [
    /^gemini-(?<major>\d+)(?:\.(?<minor>\d+))?-(?<tier>carbon|neon|hydrogen|flash|flash-lite|pro|flash-image|pro-image|flash-lite-image)(?<pin>-preview)?$/u,
    /^gemini-(?<tier>embedding)-(?<major>\d+)$/u,
  ],
  moonshot: [
    /^kimi-k(?<major>\d+)(?:\.(?<minor>\d+))?(?:-(?<tier>pro-highspeed|pro|code-highspeed|code))?$/u,
  ],
  xai: [/^grok-(?<major>\d+)(?:\.(?<minor>\d+))?$/u],
  meta: [
    /^muse-(?<tier>wonder|spark|ember)-(?<major>\d+)\.(?<minor>\d+)(?<pin>-contributor)?$/u,
  ],
  groq: [],
};

export function lineage(provider: Provider, id: string): Lineage | undefined {
  for (const rule of lineageRules[provider]) {
    const groups = rule.exec(id)?.groups;
    const major = groups?.["major"];
    if (major === undefined) continue;
    // The older unqualified flagship was replaced by Sol. Other named tiers
    // and channel variants remain distinct until a migration is documented.
    const tier =
      groups?.["tier"] ??
      (provider === "openai" && id === "gpt-5.5" ? "sol" : "base");
    return {
      tier,
      major: Number(major),
      // xAI's system card calls Grok 4.20's general-purpose generation 4.2.
      minor:
        provider === "xai" && id === "grok-4.20"
          ? 2
          : Number(groups?.["minor"] ?? 0),
      pinned: groups?.["pin"] !== undefined,
    };
  }
  return undefined;
}

export function compareVersion(a: Lineage, b: Lineage): number {
  return a.major - b.major || a.minor - b.minor;
}

export function isNewerRelease(
  previous: TrackedTier,
  nextId: string,
  nextVersion: Lineage,
): boolean {
  const comparison = compareVersion(nextVersion, previous.version);
  return (
    comparison > 0 ||
    (comparison === 0 && previous.preview && nextId !== previous.id)
  );
}

export function trackedTier(
  id: string,
  entry: JsonObject,
  version: Lineage,
): TrackedTier {
  return {
    id,
    version,
    preview: entry["status"] === "preview" || id.endsWith("-preview"),
  };
}

export function toJsonObject(value: unknown): JsonObject | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value));
  }
  return undefined;
}

export function isValidModelId(value: string): boolean {
  return /^[a-z0-9][\w.-]*$/iu.test(value);
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : undefined;
}

function includesAll(required: unknown, offered: unknown): boolean {
  const requiredItems = strings(required);
  const offeredItems = strings(offered);
  return (
    requiredItems !== undefined &&
    offeredItems !== undefined &&
    requiredItems.every((item) => offeredItems.includes(item))
  );
}

function endpoints(route: JsonObject): unknown {
  return route["endpoint"] === undefined
    ? route["endpoints"]
    : [route["endpoint"]];
}

function routesCompatible(old: JsonObject, next: JsonObject): boolean {
  if (
    old["pricingOnly"] === true ||
    next["pricingOnly"] === true ||
    next["status"] !== "current" ||
    old["provider"] !== next["provider"]
  ) {
    return false;
  }
  const oldRoutes = toJsonObject(old["routes"]);
  const newRoutes = toJsonObject(next["routes"]);
  const fromNative = toJsonObject(oldRoutes?.["native"]);
  const toNative = toJsonObject(newRoutes?.["native"]);
  if (
    oldRoutes === undefined ||
    newRoutes === undefined ||
    fromNative === undefined ||
    toNative === undefined ||
    fromNative["provider"] !== toNative["provider"]
  ) {
    return false;
  }
  return (
    includesAll(endpoints(fromNative), endpoints(toNative)) &&
    Object.keys(oldRoutes).every(
      (key) => toJsonObject(newRoutes[key]) !== undefined,
    )
  );
}

function preservesLimit(before: unknown, after: unknown): boolean {
  return (
    before === undefined ||
    (typeof before === "number" && typeof after === "number" && after >= before)
  );
}

function preservesPricingFeatures(before: unknown, after: unknown): boolean {
  const old = toJsonObject(before);
  const next = toJsonObject(after);
  if (
    old === undefined ||
    next === undefined ||
    old["modality"] !== next["modality"]
  ) {
    return false;
  }
  const required = Object.keys(
    toJsonObject(old["serviceTierMultipliers"]) ?? {},
  );
  const offered = toJsonObject(next["serviceTierMultipliers"]) ?? {};
  return required.every((tier) => Object.hasOwn(offered, tier));
}

function capabilitiesCompatible(old: JsonObject, next: JsonObject): boolean {
  const before = toJsonObject(old["capabilities"]);
  const after = toJsonObject(next["capabilities"]);
  if (
    before === undefined ||
    after === undefined ||
    before["adaptiveThinking"] !== after["adaptiveThinking"] ||
    !includesAll(before["inputModalities"], after["inputModalities"]) ||
    !includesAll(before["outputModalities"], after["outputModalities"])
  ) {
    return false;
  }
  const options = [
    "tools",
    "structuredOutputs",
    "webSearch",
    "reasoning",
    "supportsTemperature",
    "supportsTopP",
  ];
  return (
    options.every(
      (key) =>
        typeof before[key] === "boolean" &&
        typeof after[key] === "boolean" &&
        (!before[key] || after[key]),
    ) &&
    (before["effortTiers"] === undefined ||
      includesAll(before["effortTiers"], after["effortTiers"])) &&
    preservesLimit(before["maxTokens"], after["maxTokens"])
  );
}

export function compatible(old: JsonObject, next: JsonObject): boolean {
  return (
    routesCompatible(old, next) &&
    capabilitiesCompatible(old, next) &&
    preservesLimit(old["contextWindow"], next["contextWindow"]) &&
    preservesPricingFeatures(old["pricing"], next["pricing"])
  );
}

/** Provider-documented fields which community feeds cannot supply as a complete catalog entry. */
export function reviewedEntry(
  candidate: Candidate,
  direct: JsonObject | undefined,
): JsonObject | undefined {
  if (direct === undefined || candidate.id !== ASTRA) return undefined;
  const cost = toJsonObject(candidate.row["cost"]);
  const limit = toJsonObject(candidate.row["limit"]);
  if (
    cost?.["input"] !== 8 ||
    cost["output"] !== 40 ||
    cost["cache_read"] !== 0.4 ||
    cost["cache_write"] !== 10 ||
    direct["input_cost_per_token"] !== 0.000008 ||
    direct["output_cost_per_token"] !== 0.00004 ||
    limit?.["context"] !== 1_050_000 ||
    limit["input"] !== direct["max_input_tokens"] ||
    limit["output"] !== 128_000 ||
    direct["max_output_tokens"] !== 128_000
  ) {
    return undefined;
  }
  return {
    id: ASTRA,
    provider: "openai",
    displayName: "GPT-6.3 Astra",
    description: `OpenAI flagship reasoning model. API limits, supported tools, and standard pricing from ${ASTRA_DOCS} (30-minute cache-write rate).`,
    pricing: {
      modality: "text",
      input: 8,
      cachedInput: 0.4,
      cacheWrite: 10,
      output: 40,
      serviceTierMultipliers: { priority: 2, fast: 2, batch: 0.5 },
      longContextSurcharge: {
        thresholdInputTokens: 272_000,
        inputMultiplier: 2,
        outputMultiplier: 1.5,
      },
    },
    contextWindow: 1_050_000,
    capabilities: {
      inputModalities: ["text", "image", "audio"],
      outputModalities: ["text"],
      tools: true,
      structuredOutputs: true,
      webSearch: true,
      reasoning: true,
      supportsTemperature: false,
      supportsTopP: false,
      maxTokens: 128_000,
      effortTiers: ["low", "medium", "high", "xhigh", "max"],
    },
    status: "current",
    routes: {
      native: { provider: "openai", modelId: ASTRA, endpoint: "language" },
    },
  };
}

export function migrationBlocker(input: {
  from: TrackedTier;
  directEntry: JsonObject | undefined;
  before: JsonObject;
  after: JsonObject | undefined;
  nextId: string;
}): string | undefined {
  if (input.from.version.pinned || input.from.preview) {
    return "Dated, preview, and channel-specific IDs require a migration decision";
  }
  if (input.directEntry === undefined) {
    return "Latest release lacks matching first-party evidence in LiteLLM";
  }
  if (input.after === undefined) {
    return "Latest release needs a validated catalog entry";
  }
  if (input.nextId === "claude-fable-5-2") {
    return "Provider migration guide documents breaking changes to tool and thinking-block behavior";
  }
  if (!compatible(input.before, input.after)) {
    return "Catalog routes, capabilities, limits, or service tiers require compatibility review";
  }
  return undefined;
}
