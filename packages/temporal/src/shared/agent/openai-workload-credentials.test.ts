import { expect, test } from "vitest";
import { openAiWorkloadKey } from "./openai-workload-credentials.ts";
import { isProviderCredentialKey } from "./provider-credentials.ts";

test("production scopes cannot use each other's key or the old shared key", () => {
  const env = {
    TEMPORAL_NAMESPACE: "prod",
    OPENAI_API_KEY: "old-shared",
    OPENAI_API_KEY_RENOVATE_ENRICHMENT: "renovate-key",
    OPENAI_API_KEY_REDDIT_OUTREACH: "  ",
  };
  expect(openAiWorkloadKey("renovate-enrichment", env)).toBe("renovate-key");
  expect(openAiWorkloadKey("reddit-outreach", env)).toBeUndefined();
  expect(openAiWorkloadKey("homelab-audit", env)).toBeUndefined();
  expect(isProviderCredentialKey("OPENAI_API_KEY_RENOVATE_ENRICHMENT")).toBe(
    true,
  );
  expect(isProviderCredentialKey("OPENAI_API_KEY_REDDIT_OUTREACH")).toBe(true);
});

test("an explicitly supplied generic key still works for local runs", () => {
  expect(
    openAiWorkloadKey("renovate-enrichment", { OPENAI_API_KEY: "local" }),
  ).toBe("local");
  expect(
    openAiWorkloadKey("renovate-enrichment", {
      ENVIRONMENT: "production",
      OPENAI_API_KEY: "old-shared",
    }),
  ).toBeUndefined();
});
