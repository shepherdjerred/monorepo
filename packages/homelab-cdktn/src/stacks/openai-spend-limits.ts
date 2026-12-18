import type { Construct } from "constructs";
import { TerraformIterator, TerraformVariable, Token, ref } from "cdktn";
import { ProjectApiKeySpendLimit } from "#generated/providers/openai/project-api-key-spend-limit/index.ts";
import type { ProjectSpendLimit } from "#generated/providers/openai/project-spend-limit/index.ts";

/** Adopts the existing Misc limit into managed state. */
export const openAiLegacySpendLimitImport = {
  for_each:
    '${{ for key, value in var.openai_project_spend_limits : key => value if contains(["misc-monthly"], key) }}',
  to: "openai_project_spend_limit.managed[each.key]",
  id: "${var.openai_projects[each.value.project_key].project_id}",
};

/** Key caps share the project cap and live directly in the parent stack scope. */
export function addOpenAiKeySpendLimits(
  scope: Construct,
  projectSpendLimit: ProjectSpendLimit,
): ProjectApiKeySpendLimit {
  const limits = new TerraformVariable(
    scope,
    "openai_project_api_key_spend_limits",
    {
      description:
        "OpenAI API key hard spend limits, using the associated project limit",
      type: "map(object({ project_spend_limit_key = string, api_key_id = optional(string), service_account_key = optional(string) }))",
      default: {},
    },
  );
  const iterator = TerraformIterator.fromMap(Token.asAnyMap(limits.value));
  const linked =
    "var.openai_project_spend_limits[each.value.project_spend_limit_key]";
  const keySpendLimit = new ProjectApiKeySpendLimit(
    scope,
    "project_api_key_spend_limit_managed",
    {
      forEach: iterator,
      dependsOn: [projectSpendLimit],
      projectId: Token.asString(
        ref(`openai_project.managed[${linked}.project_key].id`),
      ),
      apiKeyId: Token.asString(
        ref(
          "each.value.service_account_key != null ? openai_project_service_account.service_accounts[each.value.service_account_key].api_key_id : each.value.api_key_id",
        ),
      ),
      thresholdAmount: Token.asNumber(ref(`${linked}.threshold_amount`)),
      currency: Token.asString(ref(`${linked}.currency`)),
      interval: Token.asString(ref(`${linked}.interval`)),
    },
  );
  keySpendLimit.overrideLogicalId("managed");
  return keySpendLimit;
}
