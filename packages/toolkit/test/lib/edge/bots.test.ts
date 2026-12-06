import { describe, expect, test } from "vitest";
import {
  BOT_RULES,
  buildBotUserAgentOrFilter,
  classifyBotUserAgent,
  rulesForBotCategory,
} from "#lib/edge/bots.ts";

describe("edge bot classification", () => {
  test("defines expected ai-search, ai-training, and search bots", () => {
    expect(rulesForBotCategory("ai-search").map((r) => r.name)).toEqual([
      "OAI-SearchBot",
      "ChatGPT-User",
      "Claude-SearchBot",
      "Claude-User",
      "PerplexityBot",
      "Perplexity-User",
      "MistralAI-User",
      "DuckAssistBot",
    ]);
    expect(rulesForBotCategory("ai-training").map((r) => r.name)).toEqual([
      "GPTBot",
      "ClaudeBot",
      "Google-Extended",
      "Bytespider",
      "CCBot",
      "anthropic-ai",
      "Amazonbot",
      "Meta-ExternalAgent",
    ]);
    expect(rulesForBotCategory("search").map((r) => r.name)).toEqual([
      "Googlebot",
      "bingbot",
      "DuckDuckBot",
      "Applebot",
      "YandexBot",
    ]);
    expect(rulesForBotCategory("all")).toHaveLength(BOT_RULES.length);
  });

  test("builds Cloudflare GraphQL OR userAgent_like filter per category", () => {
    const searchFilter = buildBotUserAgentOrFilter("search");
    expect(searchFilter).toEqual([
      { userAgent_like: "%Googlebot%" },
      { userAgent_like: "%bingbot%" },
      { userAgent_like: "%DuckDuckBot%" },
      { userAgent_like: "%Applebot%" },
      { userAgent_like: "%YandexBot%" },
    ]);

    const allFilter = buildBotUserAgentOrFilter("all");
    expect(allFilter).toHaveLength(BOT_RULES.length);
    expect(allFilter).toContainEqual({ userAgent_like: "%OAI-SearchBot%" });
    expect(allFilter).toContainEqual({ userAgent_like: "%GPTBot%" });
    expect(allFilter).toContainEqual({ userAgent_like: "%Googlebot%" });
  });

  test("classifies real-world user-agent strings case-insensitively", () => {
    expect(
      classifyBotUserAgent(
        "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot",
      ),
    ).toEqual({ category: "ai-search", botName: "OAI-SearchBot" });

    expect(
      classifyBotUserAgent(
        "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot",
      ),
    ).toEqual({ category: "ai-training", botName: "GPTBot" });

    expect(
      classifyBotUserAgent(
        "Mozilla/5.0 (compatible; googlebot/2.1; +http://www.google.com/bot.html)",
      ),
    ).toEqual({ category: "search", botName: "Googlebot" });

    expect(
      classifyBotUserAgent("Claude-SearchBot/1.0 (+https://anthropic.com)"),
    ).toEqual({ category: "ai-search", botName: "Claude-SearchBot" });

    expect(
      classifyBotUserAgent("Mozilla/5.0 (compatible; ClaudeBot/1.0)"),
    ).toEqual({ category: "ai-training", botName: "ClaudeBot" });

    expect(
      classifyBotUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"),
    ).toEqual({ category: "other", botName: "unknown" });
  });
});
