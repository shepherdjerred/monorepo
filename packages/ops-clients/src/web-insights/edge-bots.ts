import { z } from "zod";

export const BotCategorySchema = z.enum(["ai-search", "ai-training", "search"]);
export type BotCategory = z.infer<typeof BotCategorySchema>;

export const BotCategoryFilterSchema = z.enum([
  "ai-search",
  "ai-training",
  "search",
  "all",
]);
export type BotCategoryFilter = z.infer<typeof BotCategoryFilterSchema>;

export type BotRule = {
  readonly name: string;
  readonly category: BotCategory;
  readonly pattern: string;
};

export type BotClassification = {
  readonly category: BotCategory | "other";
  readonly botName: string;
};

export type UserAgentLikeFilter = {
  readonly userAgent_like: string;
};

export const BOT_RULES: readonly BotRule[] = [
  // ai-search
  { name: "OAI-SearchBot", category: "ai-search", pattern: "OAI-SearchBot" },
  { name: "ChatGPT-User", category: "ai-search", pattern: "ChatGPT-User" },
  {
    name: "Claude-SearchBot",
    category: "ai-search",
    pattern: "Claude-SearchBot",
  },
  { name: "Claude-User", category: "ai-search", pattern: "Claude-User" },
  { name: "PerplexityBot", category: "ai-search", pattern: "PerplexityBot" },
  {
    name: "Perplexity-User",
    category: "ai-search",
    pattern: "Perplexity-User",
  },
  {
    name: "MistralAI-User",
    category: "ai-search",
    pattern: "MistralAI-User",
  },
  { name: "DuckAssistBot", category: "ai-search", pattern: "DuckAssistBot" },

  // ai-training
  { name: "GPTBot", category: "ai-training", pattern: "GPTBot" },
  { name: "ClaudeBot", category: "ai-training", pattern: "ClaudeBot" },
  {
    name: "Google-Extended",
    category: "ai-training",
    pattern: "Google-Extended",
  },
  { name: "Bytespider", category: "ai-training", pattern: "Bytespider" },
  { name: "CCBot", category: "ai-training", pattern: "CCBot" },
  { name: "anthropic-ai", category: "ai-training", pattern: "anthropic-ai" },
  { name: "Amazonbot", category: "ai-training", pattern: "Amazonbot" },
  {
    name: "Meta-ExternalAgent",
    category: "ai-training",
    pattern: "Meta-ExternalAgent",
  },

  // search
  { name: "Googlebot", category: "search", pattern: "Googlebot" },
  { name: "bingbot", category: "search", pattern: "bingbot" },
  { name: "DuckDuckBot", category: "search", pattern: "DuckDuckBot" },
  { name: "Applebot", category: "search", pattern: "Applebot" },
  { name: "YandexBot", category: "search", pattern: "YandexBot" },
];

export function rulesForBotCategory(
  category: BotCategoryFilter,
): readonly BotRule[] {
  return category === "all"
    ? BOT_RULES
    : BOT_RULES.filter((rule) => rule.category === category);
}

export function buildBotUserAgentOrFilter(
  category: BotCategoryFilter,
): readonly UserAgentLikeFilter[] {
  return rulesForBotCategory(category).map((rule) => ({
    userAgent_like: `%${rule.pattern}%`,
  }));
}

export function classifyBotUserAgent(userAgent: string): BotClassification {
  const lowered = userAgent.toLowerCase();
  for (const rule of BOT_RULES) {
    if (lowered.includes(rule.pattern.toLowerCase())) {
      return {
        category: rule.category,
        botName: rule.name,
      };
    }
  }
  return {
    category: "other",
    botName: "unknown",
  };
}
