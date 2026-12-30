import type { PromotionStore } from "#activities/promotion/store.ts";
import { redactPayloadStrings, redactSecrets } from "#shared/redact.ts";

export function promotionDiagnosticKey(occurrenceId: string): string {
  return `diagnostics/${encodeURIComponent(occurrenceId)}.json`;
}

export async function recordPromotionDiagnostic(input: {
  store: PromotionStore;
  occurrenceId: string;
  tokens: readonly (string | undefined)[];
  diagnostic: unknown;
}): Promise<void> {
  const safe = redactPayloadStrings(input.diagnostic, (text) =>
    redactSecrets(text, input.tokens),
  );
  if (
    !(await input.store.put(
      promotionDiagnosticKey(input.occurrenceId),
      safe,
      undefined,
    ))
  )
    throw new Error("Failed promotion diagnostic already exists");
}
