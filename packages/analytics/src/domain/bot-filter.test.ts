import { describe, expect, it } from "vitest";
import { detectBotUserAgent, isBotUserAgent } from "./bot-filter.ts";

describe("bot-filter", () => {
  it("flags known crawlers, AI scrapers, headless browsers, and CLI probes", () => {
    const bots = [
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2)",
      "ClaudeBot/1.0",
      "HeadlessChrome/130.0.0.0",
      "curl/8.7.1",
      "kube-probe/1.31",
      "Prometheus/2.54.0",
      "Discordbot/2.0",
      "",
    ];

    for (const ua of bots) {
      const result = detectBotUserAgent(ua);
      expect(result.isBot, `expected bot for: ${ua}`).toBe(true);
      expect(result.reason).not.toBeNull();
    }
  });

  it("allows real desktop and mobile browsers", () => {
    const humans = [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
    ];

    for (const ua of humans) {
      expect(isBotUserAgent(ua)).toBe(false);
    }
  });

  it("treats null/undefined user-agent as non-bot (server/SDK requests)", () => {
    expect(isBotUserAgent(null)).toBe(false);
    expect(isBotUserAgent(undefined)).toBe(false);
  });
});
