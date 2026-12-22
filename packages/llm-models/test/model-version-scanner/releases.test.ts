import { expect, test } from "vitest";
import { planReleases } from "#scripts/model-version-scanner/releases.ts";

const now = new Date("2026-12-14T00:00:00Z");

function model(id: string, provider = "openai") {
  return {
    id,
    provider,
    displayName: id,
    status: "current",
    pricing: { modality: "text", input: 2, output: 10 },
    capabilities: {
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
      reasoning: true,
      tools: true,
      structuredOutputs: true,
      webSearch: true,
      supportsTemperature: false,
      supportsTopP: false,
    },
    routes: { native: { modelId: id, provider, endpoint: "language" } },
  };
}

function catalog(...entries: ReturnType<typeof model>[]) {
  return (
    JSON.stringify(
      Object.fromEntries(entries.map((entry) => [entry.id, entry])),
      null,
      2,
    ) + "\n"
  );
}

function modelsDev(
  provider: string,
  ...rows: (string | { id: string; status?: string; release_date?: string })[]
) {
  return {
    [provider]: {
      models: Object.fromEntries(
        rows.map((input) => {
          const row = typeof input === "string" ? { id: input } : input;
          return [row.id, { release_date: "2026-01-01", ...row }];
        }),
      ),
    },
  };
}

function liteLlm(provider: string, ...ids: string[]) {
  return Object.fromEntries(
    ids.map((id) => [id, { litellm_provider: provider }]),
  );
}

test("sorts stable versions numerically within the same tier", () => {
  const text = catalog(
    model("gpt-5.6-sol"),
    model("gpt-6.2-sol"),
    model("gpt-6.10-sol"),
    model("gpt-7-luna"),
  );
  const plan = planReleases(
    text,
    modelsDev(
      "openai",
      "gpt-5.6-sol",
      "gpt-6.2-sol",
      "gpt-6.10-sol",
      "gpt-7-luna",
      "gpt-8-sol-healthcare",
      "gpt-9-sol-2026-12-04",
      { id: "gpt-9-sol", status: "beta" },
      { id: "gpt-10-sol", release_date: "2027-01-01" },
      { id: "gpt-11-sol", release_date: "2026-11-31" },
    ),
    liteLlm("openai", "gpt-6.10-sol", "gpt-7-luna"),
    now,
  );

  expect(plan.upgrades["gpt-5.6-sol"]).toMatchObject({
    to: "gpt-6.10-sol",
    canEdit: true,
  });
  expect(plan.upgrades["gpt-6.2-sol"]).toMatchObject({
    to: "gpt-6.10-sol",
    canEdit: true,
  });
  expect(plan.upgrades["gpt-7-luna"]).toBeUndefined();
  expect(plan.findings).toEqual([]);
  expect(plan.catalogText).toBe(text);
});

test("selects the latest Anthropic minor version and holds dated pins", () => {
  const text = catalog(
    model("claude-sonnet-5", "anthropic"),
    model("claude-sonnet-5-20260922", "anthropic"),
    model("claude-sonnet-5-5", "anthropic"),
  );
  const plan = planReleases(
    text,
    modelsDev("anthropic", "claude-sonnet-5-5", "claude-opus-7"),
    liteLlm("anthropic", "anthropic/claude-sonnet-5-5"),
    now,
  );

  expect(plan.upgrades["claude-sonnet-5"]).toMatchObject({
    to: "claude-sonnet-5-5",
    canEdit: true,
  });
  expect(plan.upgrades["claude-sonnet-5-20260922"]).toMatchObject({
    to: "claude-sonnet-5-5",
    canEdit: false,
  });
  expect(plan.findings).toEqual([]);
});

test("reports a release gap and never borrows reseller metadata", () => {
  const text = catalog(model("gpt-5.6-sol"));
  const plan = planReleases(
    text,
    modelsDev("openai", "gpt-6-sol"),
    {
      ...liteLlm("openai", "gpt-5.6-sol"),
      ...liteLlm("openrouter", "gpt-6-sol"),
    },
    now,
  );

  expect(plan.knownIds).toContain("gpt-6-sol");
  expect(plan.findings).toEqual([
    expect.objectContaining({
      kind: "missing-catalog-entry",
      model: "gpt-6-sol",
    }),
  ]);
  expect(plan.upgrades["gpt-5.6-sol"]).toMatchObject({
    to: "gpt-6-sol",
    canEdit: false,
    reason: expect.stringContaining("first-party"),
  });
  expect(plan.catalogText).toBe(text);
});

test("reports a newer direct-provider ID without treating it as a stable successor", () => {
  const text = catalog(model("gpt-6-sol"));
  const result = planReleases(
    text,
    modelsDev("openai", "gpt-6-sol"),
    liteLlm("openai", "gpt-6-sol", "openai/gpt-7-sol", "gpt-8-nano"),
    now,
  );

  expect(result.findings).toEqual([
    expect.objectContaining({
      kind: "missing-catalog-entry",
      model: "gpt-7-sol",
    }),
  ]);
  expect(result.upgrades["gpt-6-sol"]).toBeUndefined();
  expect(result.catalogText).toBe(text);
});

test("treats xAI's older 4.20 spelling as the Grok 4.2 generation", () => {
  const plan = planReleases(
    catalog(model("grok-4.7", "xai")),
    modelsDev("xai", "grok-4.7"),
    liteLlm("xai", "grok-4.20", "grok-4.7"),
    now,
  );
  expect(plan.findings).toEqual([]);
  expect(plan.upgrades).toEqual({});
});

test("blocks upgrades that lose SDK routing or capabilities", () => {
  const before = model("gpt-5.6-sol");
  const after = model("gpt-6-sol");
  const text = JSON.stringify({
    "gpt-5.6-sol": {
      ...before,
      routes: { ...before.routes, codexSdk: { modelId: before.id } },
    },
    "gpt-6-sol": {
      ...after,
      capabilities: { ...after.capabilities, webSearch: false },
    },
  });
  const primary = modelsDev("openai", "gpt-5.6-sol", "gpt-6-sol");
  const secondary = liteLlm("openai", "gpt-6-sol");
  const plan = planReleases(text, primary, secondary, now);
  expect(plan.upgrades["gpt-5.6-sol"]).toMatchObject({
    to: "gpt-6-sol",
    canEdit: false,
  });
  expect(
    planReleases(
      catalog(before, {
        ...after,
        capabilities: { ...after.capabilities, webSearch: false },
      }),
      primary,
      secondary,
      now,
    ).upgrades["gpt-5.6-sol"]?.canEdit,
  ).toBe(false);
});

function astraPrimary(cacheWrite: number) {
  return {
    openai: {
      models: {
        "gpt-6.3-astra": {
          id: "gpt-6.3-astra",
          release_date: "2026-12-11",
          cost: {
            input: 8,
            output: 40,
            cache_read: 0.4,
            cache_write: cacheWrite,
          },
          limit: { context: 1_050_000, input: 922_000, output: 128_000 },
        },
      },
    },
  };
}

test("appends the provider-reviewed catalog entry only while feed data agrees", () => {
  const text = catalog(model("gpt-6.2-astra"));
  const secondary = {
    "gpt-6.3-astra": {
      litellm_provider: "openai",
      input_cost_per_token: 0.000008,
      output_cost_per_token: 0.00004,
      max_input_tokens: 922_000,
      max_output_tokens: 128_000,
    },
  };

  const plan = planReleases(text, astraPrimary(10), secondary, now);
  expect(plan.findings).toEqual([
    expect.objectContaining({ kind: "catalog-added", model: "gpt-6.3-astra" }),
  ]);
  expect(JSON.parse(plan.catalogText)).toMatchObject({
    "gpt-6.2-astra": model("gpt-6.2-astra"),
    "gpt-6.3-astra": {
      pricing: { input: 8, output: 40 },
      routes: { native: { endpoint: "language" } },
    },
  });
  expect(planReleases(text, astraPrimary(12), secondary, now).catalogText).toBe(
    text,
  );
});

test("an empty or reseller-only provider response cannot produce a clean result", () => {
  const text = catalog(model("gpt-6-sol"));
  expect(() =>
    planReleases(text, {}, liteLlm("openai", "gpt-6-sol"), now),
  ).toThrow("Incomplete first-party release coverage for openai");
  expect(() =>
    planReleases(
      text,
      modelsDev("openai", "gpt-6-sol"),
      liteLlm("azure", "gpt-6-sol"),
      now,
    ),
  ).toThrow("Incomplete first-party release coverage for openai");
});

test("explicit provider migration warnings override catalog-level compatibility", () => {
  const text = catalog(
    model("claude-fable-5-1", "anthropic"),
    model("claude-fable-5-2", "anthropic"),
  );
  const plan = planReleases(
    text,
    modelsDev("anthropic", "claude-fable-5-1", "claude-fable-5-2"),
    liteLlm("anthropic", "claude-fable-5-2"),
    now,
  );
  expect(plan.upgrades["claude-fable-5-1"]).toMatchObject({
    to: "claude-fable-5-2",
    canEdit: false,
    reason: expect.stringContaining("breaking changes"),
  });
});

test("surfaces a same-number preview graduation for catalog and route review", () => {
  const preview = "gemini-4.1-flash-image-preview";
  const stable = "gemini-4.1-flash-image";
  const text = catalog({ ...model(preview, "google"), status: "preview" });
  const plan = planReleases(
    text,
    modelsDev("google", stable),
    liteLlm("gemini", stable),
    now,
  );

  expect(plan.upgrades[preview]).toMatchObject({ to: stable, canEdit: false });
  expect(plan.findings).toEqual([
    expect.objectContaining({ kind: "missing-catalog-entry", model: stable }),
  ]);
  expect(plan.catalogText).toBe(text);
});

test("reports a provider-confirmed in-place lifecycle change without editing the catalog", () => {
  const id = "gpt-6-sol";
  const text = catalog({ ...model(id), status: "preview" });
  const plan = planReleases(
    text,
    modelsDev("openai", { id, status: "stable" }),
    liteLlm("openai", id),
    now,
  );

  expect(plan.findings).toEqual([
    expect.objectContaining({ kind: "catalog-lifecycle", model: id }),
  ]);
  expect(plan.catalogText).toBe(text);
});

test("reports a documented retirement across release naming schemes", () => {
  const oldId = "gemini-3.1-flash-image-preview";
  const newId = "gemini-nano-banana-3";
  const text = catalog(
    { ...model(oldId, "google"), status: "preview" },
    model(newId, "google"),
  );
  const plan = planReleases(
    text,
    modelsDev("google", "gemini-3.1-flash-image"),
    liteLlm("gemini", newId),
    now,
  );

  expect(plan.upgrades[oldId]).toMatchObject({ to: newId, canEdit: false });
  expect(plan.findings).toEqual([
    expect.objectContaining({
      kind: "provider-migration",
      model: oldId,
      replacement: newId,
      source: "https://aistudio.google.com/docs/deprecations",
    }),
  ]);
  expect(plan.catalogText).toBe(text);
});

test("reports a partial coverage gap and rejects feeds missing every tracked tier", () => {
  const sol = "gpt-6-sol";
  const luna = "gpt-6-luna";
  const primary = modelsDev("openai", sol);
  const direct = liteLlm("openai", sol);
  const partial = planReleases(
    catalog(model(sol), model(luna)),
    primary,
    direct,
    now,
  );

  expect(partial.findings).toEqual([
    expect.objectContaining({ kind: "missing-release-evidence", model: luna }),
  ]);
  expect(partial.upgrades[luna]).toBeUndefined();
  expect(() =>
    planReleases(catalog(model(luna)), primary, direct, now),
  ).toThrow(
    "Incomplete first-party release coverage for all tracked openai tiers",
  );
});

test("keeps reviewing covered tiers when another provider omits all of its tracked tiers", () => {
  const sol = "gpt-6-sol";
  const sonnet = "claude-sonnet-5-5";
  const unrelated = "claude-opus-5-5";
  const plan = planReleases(
    catalog(model(sol), model(sonnet, "anthropic")),
    { ...modelsDev("openai", sol), ...modelsDev("anthropic", unrelated) },
    { ...liteLlm("openai", sol), ...liteLlm("anthropic", unrelated) },
    now,
  );

  expect(plan.findings).toEqual([
    expect.objectContaining({
      kind: "missing-release-evidence",
      model: sonnet,
    }),
  ]);
  expect(plan.upgrades[sonnet]).toBeUndefined();
});
