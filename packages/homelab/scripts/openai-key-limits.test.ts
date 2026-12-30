import { describe, expect, test } from "vitest";
import { z } from "zod";
import { openAiKeyScopes } from "./openai-key-limits.ts";
import { platformDesiredStateVariables } from "./platform-desired-state.ts";

async function desiredState(): Promise<Record<string, unknown>> {
  return z
    .record(z.string(), z.unknown())
    .parse(
      await Bun.file(
        new URL("../src/tofu/openai/desired-state.json", import.meta.url),
      ).json(),
    );
}

describe("OpenAI key spending limits", () => {
  test("binds the sole llm-gateway service account to its monthly spend limit", async () => {
    const state = platformDesiredStateVariables(await desiredState(), "openai");
    expect(Object.keys(state.openai_service_accounts)).toEqual([
      "llm-gateway-2026-12",
    ]);
    expect(state.openai_project_api_key_spend_limits).toEqual({
      "llm-gateway-2026-12": {
        service_account_key: "llm-gateway-2026-12",
        project_spend_limit_key: "llm-gateway-monthly",
      },
    });
    expect(state.openai_project_spend_limits).toMatchObject({
      "llm-gateway-monthly": {
        project_key: "llm-gateway",
        threshold_amount: 20_000,
      },
    });
  });

  test("rejects empty scope lists and duplicate endpoint permissions", () => {
    expect(openAiKeyScopes.safeParse([]).success).toBe(false);
    expect(
      openAiKeyScopes.safeParse(["api.responses.write", "api.responses.write"])
        .success,
    ).toBe(false);
  });

  test("accepts older snapshots without key limit declarations", async () => {
    const desired = await desiredState();
    delete desired.openai_project_api_key_spend_limits;
    expect(
      platformDesiredStateVariables(desired, "openai")
        .openai_project_api_key_spend_limits,
    ).toEqual({});
    const schema = z
      .object({ oneOf: z.array(z.object({ required: z.array(z.string()) })) })
      .parse(
        await Bun.file(
          new URL(
            "../src/tofu/platform-desired-state.schema.json",
            import.meta.url,
          ),
        ).json(),
      );
    expect(schema.oneOf[0]?.required).not.toContain(
      "openai_project_api_key_spend_limits",
    );
  });

  test("rejects missing project caps and duplicate API keys", async () => {
    const desired = await desiredState();
    const first = {
      project_spend_limit_key: "llm-gateway-monthly",
      api_key_id: "key_existing",
    };
    desired.openai_project_api_key_spend_limits = {
      original: first,
      duplicate: { ...first, project_spend_limit_key: "missing" },
    };
    expect(() => platformDesiredStateVariables(desired, "openai")).toThrow(
      "Must reference a declared project spend limit",
    );
    desired.openai_project_api_key_spend_limits = {
      original: first,
      duplicate: first,
    };
    expect(() => platformDesiredStateVariables(desired, "openai")).toThrow(
      "An API key may have only one spend limit",
    );
  });

  test("binds generated keys to the spend limit of the same project", async () => {
    const desired = await desiredState();
    const account = "llm-gateway-2026-12";
    const generated = {
      project_spend_limit_key: "llm-gateway-monthly",
      service_account_key: account,
    };
    desired.openai_project_api_key_spend_limits = { generated };
    expect(
      platformDesiredStateVariables(desired, "openai")
        .openai_project_api_key_spend_limits,
    ).toEqual({ generated });
    const RecordSchema = z.record(z.string(), z.unknown());
    desired.openai_projects = {
      ...RecordSchema.parse(desired.openai_projects),
      other: { name: "Other" },
    };
    desired.openai_project_spend_limits = {
      ...RecordSchema.parse(desired.openai_project_spend_limits),
      "other-monthly": {
        project_key: "other",
        threshold_amount: 1000,
        currency: "USD",
        interval: "month",
      },
    };
    desired.openai_project_api_key_spend_limits = {
      otherProject: { ...generated, project_spend_limit_key: "other-monthly" },
    };
    expect(() => platformDesiredStateVariables(desired, "openai")).toThrow(
      "Must reference a declared service account in the project that owns this spend limit",
    );
    desired.openai_project_api_key_spend_limits = {
      ambiguous: { ...generated, api_key_id: "key_existing" },
    };
    expect(() => platformDesiredStateVariables(desired, "openai")).toThrow();
  });
});
