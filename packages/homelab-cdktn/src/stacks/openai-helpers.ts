import { TerraformIterator, TerraformVariable, Token, ref } from "cdktn";
import type { Construct } from "constructs";
import { pinnedProviderVersion } from "#src/homelab-stack.ts";

export const openaiStackHelpers = {
  stackOptions: {
    requiredVersion: ">= 1.9.0",
    providerConstraints: {
      openai: pinnedProviderVersion("registry.opentofu.org/openai/openai"),
      openaikeys: pinnedProviderVersion(
        "registry.opentofu.org/jianyuan/openai",
      ),
    },
  },
  mapVariable(
    scope: Construct,
    id: string,
    description: string,
    type: string,
  ): TerraformVariable {
    return new TerraformVariable(scope, id, {
      description,
      type: `map(object({ ${type} }))`,
      default: {},
    });
  },
} as const;

/** `try(each.value.<attribute>, null)`: an attribute the desired state may omit. */
export function optional(attribute: string) {
  return ref(`try(each.value.${attribute}, null)`);
}

export function each(variable: TerraformVariable) {
  return TerraformIterator.fromMap(Token.asAnyMap(variable.value));
}

export const PROJECT_ID =
  "${openai_project.managed[each.value.project_key].id}";
export const GROUP_ID = "${openai_group.managed[each.value.group_key].id}";
