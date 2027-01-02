import { z } from "zod";

import {
  AliasSlugSchema,
  MAX_FALLBACK_TARGETS,
  ProviderSchema,
  RETRYABLE_STATUSES,
  type ModelAlias,
  type UpsertAliasRequest,
} from "#modules/llm/schema.ts";

const TargetSchema = z.object({
  provider: ProviderSchema,
  model: z.string().trim().min(1),
});

const DraftTargetSchema = z.object({
  provider: z.string(),
  model: z.string(),
});

export const AliasFormSchema = z.object({
  alias: z
    .string()
    .trim()
    .refine(
      (text) => AliasSlugSchema.safeParse(text).success,
      "Use only letters, digits, dots, underscores and hyphens.",
    ),
  target: z.custom<AliasTarget>(
    (value) => TargetSchema.safeParse(value).success,
    "Choose a provider and a model.",
  ),
  chain: z
    .array(DraftTargetSchema)
    .max(MAX_FALLBACK_TARGETS)
    .refine(
      (chain) => chain.every((step) => TargetSchema.safeParse(step).success),
      "Choose a provider and a model for every fallback.",
    ),
  retryOn: z
    .array(z.number())
    .min(1, "Choose at least one status, or remove the fallbacks."),
  enabled: z.boolean(),
});

/** Plain text while editing: a stored alias may name a retired provider. */
export type AliasTarget = { readonly provider: string; readonly model: string };
export type AliasForm = {
  readonly alias: string;
  readonly target: AliasTarget;
  readonly chain: readonly AliasTarget[];
  readonly retryOn: readonly number[];
  readonly enabled: boolean;
};

/** The targets after the first. The single older fallback is a chain of one. */
export function chainOf(alias: ModelAlias): readonly AliasTarget[] {
  if (alias.fallback_chain !== undefined && alias.fallback_chain.length > 0) {
    return alias.fallback_chain;
  }
  return alias.fallback_provider === null || alias.fallback_model === null
    ? []
    : [{ provider: alias.fallback_provider, model: alias.fallback_model }];
}

export function aliasToForm(alias: ModelAlias): AliasForm {
  return {
    alias: alias.alias,
    target: { provider: alias.target_provider, model: alias.target_model },
    chain: chainOf(alias),
    retryOn: alias.retry_on_statuses ?? RETRYABLE_STATUSES,
    enabled: alias.enabled,
  };
}

/**
 * The first fallback is also sent the older way, which a gateway without
 * chains reads and a newer one ignores beside a chain.
 */
export function aliasRequest(form: AliasForm): UpsertAliasRequest {
  const target = TargetSchema.parse(form.target);
  const chain = z.array(TargetSchema).parse(form.chain);
  return {
    alias: form.alias.trim(),
    target_provider: target.provider,
    target_model: target.model,
    fallback_provider: chain[0]?.provider ?? null,
    fallback_model: chain[0]?.model ?? null,
    fallback_chain: chain,
    retry_on_statuses: RETRYABLE_STATUSES.filter((status) =>
      form.retryOn.includes(status),
    ),
    enabled: form.enabled,
  };
}
