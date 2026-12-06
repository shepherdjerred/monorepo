import { describe, expect, it } from "vitest";
import {
  AI_REFERRER_PROVIDERS,
  classifyAiReferrer,
  getAiReferrerLabel,
} from "./ai-referrers.ts";

describe("ai-referrers domain classifier", () => {
  it("defines unique provider IDs, lowercase domains, and lowercase UTM sources", () => {
    const ids = new Set<string>();
    const domains = new Set<string>();
    const utms = new Set<string>();

    expect(AI_REFERRER_PROVIDERS).toHaveLength(12);
    for (const spec of AI_REFERRER_PROVIDERS) {
      expect(ids.has(spec.id)).toBe(false);
      ids.add(spec.id);
      expect(spec.label.length).toBeGreaterThan(0);
      expect(spec.domains.length).toBeGreaterThan(0);
      for (const domain of spec.domains) {
        expect(domain).toBe(domain.toLowerCase());
        expect(domain.startsWith("www.")).toBe(false);
        expect(domains.has(domain)).toBe(false);
        domains.add(domain);
      }
      for (const utm of spec.utmSources) {
        expect(utm).toBe(utm.toLowerCase());
        expect(utms.has(utm)).toBe(false);
        utms.add(utm);
      }
    }
  });

  it("matches exact domains, www-prefixed domains, and subdomains case-insensitively", () => {
    expect(classifyAiReferrer("chatgpt.com", null)).toEqual({
      provider: "chatgpt",
      label: "ChatGPT",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("WWW.ChatGPT.com", null)).toEqual({
      provider: "chatgpt",
      label: "ChatGPT",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("chat.openai.com", null)).toEqual({
      provider: "chatgpt",
      label: "ChatGPT",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("docs.perplexity.ai", null)).toEqual({
      provider: "perplexity",
      label: "Perplexity",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("CLAUDE.AI", null)).toEqual({
      provider: "claude",
      label: "Claude",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("copilot.microsoft.com", null)).toEqual({
      provider: "copilot",
      label: "Microsoft Copilot",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("gemini.google.com", null)).toEqual({
      provider: "gemini",
      label: "Gemini",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("kagi.com", null)).toEqual({
      provider: "kagi",
      label: "Kagi",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("x.ai", null)).toEqual({
      provider: "grok",
      label: "Grok",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("meta.ai", null)).toEqual({
      provider: "meta_ai",
      label: "Meta AI",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("chat.mistral.ai", null)).toEqual({
      provider: "mistral",
      label: "Mistral",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("chat.deepseek.com", null)).toEqual({
      provider: "deepseek",
      label: "DeepSeek",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("poe.com", null)).toEqual({
      provider: "poe",
      label: "Poe",
      matchedBy: "referrer",
    });
    expect(classifyAiReferrer("you.com", null)).toEqual({
      provider: "you",
      label: "You.com",
      matchedBy: "referrer",
    });
  });

  it("matches utm_source when referrer is absent or direct", () => {
    expect(classifyAiReferrer(null, "chatgpt.com")).toEqual({
      provider: "chatgpt",
      label: "ChatGPT",
      matchedBy: "utm",
    });
    expect(classifyAiReferrer("$direct", "  OpenAI  ")).toEqual({
      provider: "chatgpt",
      label: "ChatGPT",
      matchedBy: "utm",
    });
    expect(classifyAiReferrer(undefined, "anthropic")).toEqual({
      provider: "claude",
      label: "Claude",
      matchedBy: "utm",
    });
    expect(classifyAiReferrer(null, "perplexity.ai")).toEqual({
      provider: "perplexity",
      label: "Perplexity",
      matchedBy: "utm",
    });
    expect(classifyAiReferrer(null, "gemini.google.com")).toEqual({
      provider: "gemini",
      label: "Gemini",
      matchedBy: "utm",
    });
    expect(classifyAiReferrer(null, "kagi")).toEqual({
      provider: "kagi",
      label: "Kagi",
      matchedBy: "utm",
    });
  });

  it("reports matchedBy='both' when domain and utm agree, and prefers referrer on conflict", () => {
    expect(classifyAiReferrer("www.chatgpt.com", "chatgpt.com")).toEqual({
      provider: "chatgpt",
      label: "ChatGPT",
      matchedBy: "both",
    });
    expect(classifyAiReferrer("perplexity.ai", "chatgpt")).toEqual({
      provider: "perplexity",
      label: "Perplexity",
      matchedBy: "referrer",
    });
  });

  it("rejects non-AI referrers and lookalike suffix spoofs", () => {
    expect(classifyAiReferrer("google.com", null)).toBeNull();
    expect(classifyAiReferrer("www.google.com", "organic")).toBeNull();
    expect(classifyAiReferrer("notchatgpt.com", null)).toBeNull();
    expect(classifyAiReferrer("myclaude.ai", null)).toBeNull();
    expect(classifyAiReferrer("openai.com", null)).toBeNull();
    expect(classifyAiReferrer("microsoft.com", null)).toBeNull();
    expect(classifyAiReferrer(null, "you")).toBeNull();
    expect(classifyAiReferrer(null, null)).toBeNull();
  });

  it("returns display labels for known providers and falls back to ID for unknown", () => {
    expect(getAiReferrerLabel("chatgpt")).toBe("ChatGPT");
    expect(getAiReferrerLabel("meta_ai")).toBe("Meta AI");
    expect(getAiReferrerLabel("custom")).toBe("custom");
  });
});
