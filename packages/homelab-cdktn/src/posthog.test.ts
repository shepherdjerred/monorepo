import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  TerraformSchema,
  enforcedEncryption,
  useSynthesizedApp,
} from "#src/testing.ts";

const ORGANIZATION = "019fe7f8-ecce-0000-adca-fe93618022c7";
const PROJECT = "549883";

const ConfigurationSchema = z.looseObject({
  terraform: TerraformSchema,
  provider: z.record(z.string(), z.unknown()),
  variable: z.record(z.string(), z.unknown()),
  resource: z.unknown().optional(),
  locals: z.unknown().optional(),
  import: z.unknown().optional(),
  moved: z.unknown().optional(),
  removed: z.unknown().optional(),
  output: z.unknown().optional(),
});

const readStack = useSynthesizedApp();
const posthog = () => readStack("posthog", ConfigurationSchema);

describe("posthog", () => {
  test("has no PostHog resources, imports, or prevent_destroy", () => {
    const stack = posthog();
    expect(stack.resource).toBeUndefined();
    expect(stack.locals).toBeUndefined();
    expect(stack.import).toBeUndefined();
    expect(stack.moved).toBeUndefined();
    expect(stack.removed).toBeUndefined();
    expect(stack.output).toBeUndefined();
    expect(JSON.stringify(stack)).not.toContain("prevent_destroy");
    expect(JSON.stringify(stack)).not.toContain("posthog_project");
  });

  test("keeps the provider, its constraint and the key provider its state records", () => {
    const { terraform, provider, variable } = posthog();
    expect(terraform.required_providers).toEqual({
      posthog: { source: "posthog/posthog", version: "~> 1.0" },
    });
    expect(provider).toEqual({
      posthog: [{ organization_id: ORGANIZATION, project_id: PROJECT }],
    });
    // Encrypted state names its key provider; another name cannot read it.
    expect(terraform.encryption).toEqual(
      enforcedEncryption({
        variable: "state_passphrase",
        keyProvider: "posthog",
        method: "posthog",
      }),
    );
    expect(variable).toEqual({
      state_passphrase: {
        description:
          "Passphrase used to encrypt this stack's state and plan data.",
        sensitive: true,
        type: "string",
        validation: [
          {
            condition: "${(length(var.state_passphrase) >= 16)}",
            error_message:
              "The PostHog state passphrase must contain at least 16 characters.",
          },
        ],
      },
    });
  });
});
