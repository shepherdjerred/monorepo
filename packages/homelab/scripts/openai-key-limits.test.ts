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
  test("defines independent budgets and endpoint scopes for local callers", async () => {
    const state = platformDesiredStateVariables(await desiredState(), "openai");
    expect(state.openai_service_accounts).toMatchObject({
      "herdr-naming": {
        project_key: "herdr-naming",
        key_scopes: ["api.responses.write"],
      },
      "scout-local": {
        project_key: "scout-local",
        key_scopes: ["api.decisions.write", "api.responses.write"],
      },
    });
    for (const unit of ["herdr-naming", "scout-local"]) {
      expect(state.openai_project_api_key_spend_limits).toMatchObject({
        [unit]: {
          service_account_key: unit,
          project_spend_limit_key: `${unit}-monthly`,
        },
      });
      expect(state.openai_project_spend_limits).toMatchObject({
        [`${unit}-monthly`]: { project_key: unit, threshold_amount: 1000 },
      });
    }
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
      project_spend_limit_key: "temporal-monthly",
      api_key_id: "key_existing",
    };
    desired.openai_project_api_key_spend_limits = {
      original: first,
      duplicate: { ...first, project_spend_limit_key: "missing" },
    };
    expect(() => platformDesiredStateVariables(desired, "openai")).toThrow(
      "Must reference a declared project spend limit",
    );
    expect(() => platformDesiredStateVariables(desired, "openai")).toThrow(
      "An API key may have only one spend limit",
    );
  });

  test("binds generated keys to the spend limit of the same project", async () => {
    const desired = await desiredState();
    const account = "temporal-prod-2026-09";
    const generated = {
      project_spend_limit_key: "temporal-monthly",
      service_account_key: account,
    };
    desired.openai_project_api_key_spend_limits = { generated };
    expect(
      platformDesiredStateVariables(desired, "openai")
        .openai_project_api_key_spend_limits,
    ).toEqual({ generated });
    desired.openai_project_api_key_spend_limits = {
      otherProject: { ...generated, project_spend_limit_key: "misc-monthly" },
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
