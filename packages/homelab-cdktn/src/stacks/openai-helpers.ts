import { TerraformIterator, Token, ref } from "cdktn";
import type { TerraformVariable } from "cdktn";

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
