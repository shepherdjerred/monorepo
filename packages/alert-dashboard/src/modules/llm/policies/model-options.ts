import type { PickerOption } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import { llmAliasesQuery } from "#modules/llm/api.ts";
import { providerTitle } from "#modules/llm/presentation.ts";
import { catalogQuery } from "#modules/llm/reports/api.ts";
import { ProviderSchema } from "#modules/llm/schema.ts";

export const PROVIDER_OPTIONS: readonly PickerOption[] =
  ProviderSchema.options.map((provider) => ({
    value: provider,
    label: providerTitle(provider),
  }));

/** Catalog models, by provider when one is given, with `kept` always there. */
export function useModelOptions(options: {
  readonly provider?: string;
  readonly kept: readonly string[];
}): PickerOption[] {
  const catalog = useQuery(catalogQuery());
  const models = (catalog.data?.models ?? []).filter(
    (model) =>
      model.pricingOnly !== true &&
      (options.provider === undefined || model.provider === options.provider),
  );
  const listed = new Set(models.map((model) => model.id));
  return [
    ...options.kept
      .filter((id) => id !== "" && !listed.has(id))
      .map((id) => ({ value: id, label: id })),
    ...models.map((model) => ({
      value: model.id,
      label: model.id,
      description: model.displayName,
    })),
  ];
}

/** Aliases are names a key can allow, beside models and prefixes. */
export function useAliasOptions(): PickerOption[] {
  const aliases = useQuery(llmAliasesQuery());
  return (aliases.data ?? []).map((alias) => ({
    value: alias.alias,
    label: alias.alias,
    description: "Alias",
  }));
}

/** Lets the operator type a name that no list has, such as `gpt-*`. */
export function typedOption(query: string): PickerOption | undefined {
  const value = query.trim();
  return value === "" ? undefined : { value, label: value };
}
