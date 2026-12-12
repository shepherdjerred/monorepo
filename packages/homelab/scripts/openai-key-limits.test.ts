import { describe, expect, test } from "vitest";
import { z } from "zod";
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
    const limits = z
      .record(
        z.string(),
        z.object({
          project_spend_limit_key: z.string(),
          api_key_id: z.string(),
        }),
      )
      .parse(desired.openai_project_api_key_spend_limits);
    const first = Object.values(limits)[0];
    if (first === undefined)
      throw new Error("Expected a managed API key limit");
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
});
