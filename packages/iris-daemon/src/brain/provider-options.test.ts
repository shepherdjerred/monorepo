import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildTurnProviderConfig,
  getModelEffortTiers,
  modelSupportsWebSearch,
} from "#src/brain/provider-options.ts";
import { loadDaemonConfig } from "#src/config/paths.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe("provider-options across Anthropic, OpenAI, and Google", () => {
  it("enables summarized adaptive thinking, session-aware prompt caching, effort, web_search, and web_fetch for Anthropic", () => {
    const topicCfg = buildTurnProviderConfig({
      modelId: "claude-sonnet-5-6",
      sessionId: "topic-1",
      reasoningEffort: "high",
      webSearchEnabled: true,
    });
    expect(topicCfg.provider).toBe("anthropic");
    expect(topicCfg.promptCacheKey).toBeUndefined();
    expect(topicCfg.effectiveEffort).toBe("high");
    expect(topicCfg.providerOptions["anthropic"]).toEqual({
      cacheControl: { type: "ephemeral" },
      sendReasoning: true,
      thinking: { type: "adaptive", display: "summarized" },
      effort: "high",
    });
    expect(topicCfg.useWebSearch).toBe(true);
    expect(topicCfg.useWebFetch).toBe(true);
    expect(topicCfg.useUrlContext).toBe(false);
    expect(topicCfg.webSearchLocation).toBeUndefined();

    const homeCfg = buildTurnProviderConfig({
      modelId: "claude-sonnet-5-6",
      sessionId: "home",
      sessionKind: "home",
      reasoningEffort: "auto",
      webSearchEnabled: true,
    });
    expect(homeCfg.providerOptions["anthropic"]).toEqual({
      cacheControl: { type: "ephemeral", ttl: "1h" },
      sendReasoning: true,
      thinking: { type: "adaptive", display: "summarized" },
    });
    expect(homeCfg.useWebFetch).toBe(true);

    const noSearch = buildTurnProviderConfig({
      modelId: "claude-sonnet-5-6",
      sessionId: "topic-1",
      sessionKind: "topic",
      reasoningEffort: "auto",
      webSearchEnabled: false,
    });
    expect(noSearch.useWebSearch).toBe(false);
    expect(noSearch.useWebFetch).toBe(false);
  });

  it("enables 24h promptCacheRetention, reasoningSummary, encrypted reasoning include, session promptCacheKey, and localized web_search for OpenAI", () => {
    const cfg = buildTurnProviderConfig({
      modelId: "gpt-6.2-sol",
      sessionId: "topic-2",
      reasoningEffort: "xhigh",
      webSearchEnabled: true,
    });
    expect(cfg.provider).toBe("openai");
    expect(cfg.promptCacheKey).toBe("iris:topic-2");
    expect(cfg.effectiveEffort).toBe("xhigh");
    expect(cfg.providerOptions["openai"]).toEqual({
      promptCacheRetention: "24h",
      reasoningSummary: "detailed",
      include: ["reasoning.encrypted_content"],
      reasoningEffort: "xhigh",
    });
    expect(cfg.useWebSearch).toBe(true);
    expect(cfg.useWebFetch).toBe(false);
    expect(cfg.useUrlContext).toBe(false);
    expect(cfg.webSearchLocation).toEqual({
      type: "approximate",
      country: "US",
      timezone: "America/Los_Angeles",
    });
  });

  it("enables includeThoughts, clamps thinkingLevel per model, and gates webSearch + urlContext on mixed-tool Gemini models", () => {
    const neon = buildTurnProviderConfig({
      modelId: "gemini-4-neon",
      sessionId: "topic-3",
      reasoningEffort: "xhigh",
      webSearchEnabled: true,
    });
    expect(neon.provider).toBe("google");
    expect(neon.effectiveEffort).toBe("xhigh");
    expect(neon.providerOptions["google"]).toEqual({
      thinkingConfig: { includeThoughts: true, thinkingLevel: "xhigh" },
    });
    expect(neon.useWebSearch).toBe(true);
    expect(neon.useWebFetch).toBe(false);
    expect(neon.useUrlContext).toBe(true);
    expect(neon.webSearchLocation).toBeUndefined();

    const neonNoSearch = buildTurnProviderConfig({
      modelId: "gemini-4-neon",
      sessionId: "topic-3",
      reasoningEffort: "auto",
      webSearchEnabled: false,
    });
    expect(neonNoSearch.useWebSearch).toBe(false);
    expect(neonNoSearch.useUrlContext).toBe(false);

    const flash38 = buildTurnProviderConfig({
      modelId: "gemini-3.8-flash",
      sessionId: "topic-3",
      reasoningEffort: "medium",
      webSearchEnabled: true,
    });
    expect(flash38.useWebSearch).toBe(true);
    expect(flash38.useUrlContext).toBe(true);

    const flash37 = buildTurnProviderConfig({
      modelId: "gemini-3.7-flash",
      sessionId: "topic-3",
      reasoningEffort: "medium",
      webSearchEnabled: true,
    });
    expect(flash37.useUrlContext).toBe(false);

    const carbon = buildTurnProviderConfig({
      modelId: "gemini-4-carbon",
      sessionId: "topic-3",
      reasoningEffort: "max",
      webSearchEnabled: true,
    });
    expect(carbon.effectiveEffort).toBe("high");
    expect(carbon.providerOptions["google"]).toEqual({
      thinkingConfig: { includeThoughts: true, thinkingLevel: "high" },
    });
    expect(carbon.useUrlContext).toBe(true);
    expect(getModelEffortTiers("gemini-4-carbon")).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(modelSupportsWebSearch("gemini-4-neon")).toBe(true);
  });
});

describe("session-store chat management (pin, archive, delete)", () => {
  it("sorts Home -> Pinned -> Active -> Archived and protects Home from deletion", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "iris-chat-mgmt-"));
    tempDirs.push(dir);
    const config = await loadDaemonConfig({ irisHome: dir });
    const store = new FileSqliteSessionStore(config);
    await store.initialize();

    try {
      const a = await store.createTopic({
        title: "Alpha",
        modelId: config.defaultDeepModel,
        modelTier: "deep",
        ephemeral: false,
      });
      const b = await store.createTopic({
        title: "Beta",
        modelId: config.defaultDeepModel,
        modelTier: "deep",
        ephemeral: false,
      });
      const c = await store.createTopic({
        title: "Gamma",
        modelId: config.defaultDeepModel,
        modelTier: "deep",
        ephemeral: false,
      });

      await store.saveSessionMeta({
        ...a,
        pinned: true,
        updatedAt: "2026-12-27T01:00:00.000Z",
      });
      await store.saveSessionMeta({
        ...b,
        archivedAt: "2026-12-27T03:00:00.000Z",
        updatedAt: "2026-12-27T03:00:00.000Z",
      });
      await store.saveSessionMeta({
        ...c,
        updatedAt: "2026-12-27T02:00:00.000Z",
      });

      expect(store.listSessions().map((s) => s.id)).toEqual([
        "home",
        a.id,
        c.id,
        b.id,
      ]);

      await expect(store.deleteTopic("home")).rejects.toThrow(/Home/u);
      expect(await store.deleteTopic(b.id)).toBe(true);
      expect(store.getSession(b.id)).toBeNull();
      expect(store.listSessions().map((s) => s.id)).toEqual([
        "home",
        a.id,
        c.id,
      ]);
    } finally {
      store.close();
    }
  });
});
