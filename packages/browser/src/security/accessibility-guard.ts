import { applyIdpiGuard, scanForPromptInjection } from "./idpi.ts";
import { ScanBudget, ScanLimitError } from "./injection/budget.ts";
import { assessInjection } from "./injection/scan.ts";

const BLOCK_PREFIX = "snapshot blocked by IDPI scanner";

export type AccessibilityGuardResult = {
  readonly untrustedContent: boolean;
  readonly idpiNotice: string;
  readonly idpiWarning?: string;
  readonly blockReason?: string;
};

/**
 * Scans what an accessibility snapshot or capture would return. It is stricter
 * than the default scan: it gives PinchTab's verdict as well, and refuses a
 * page whatever its origin and the configured mode, as PinchTab does. Reasons
 * name rules only, never page text, because `nodeText` holds unmasked values.
 */
export async function guardAccessibilityText(input: {
  readonly nodeText: string;
  readonly title: string;
  readonly address: string;
  readonly origin: string;
  readonly tabId: string;
  readonly extraTrustedDomains: readonly string[];
}): Promise<AccessibilityGuardResult> {
  const { nodeText, title } = input;
  const all = [input.address, title, nodeText].join("\n");
  const { untrustedContent, idpiNotice } = applyIdpiGuard({
    content: "",
    url: input.origin,
    tabId: input.tabId,
    mode: "wrap-only",
    extraTrustedDomains: input.extraTrustedDomains,
  });
  const phrases = scanForPromptInjection(all);
  try {
    const budget = new ScanBudget(all);
    const page = await assessInjection(nodeText, budget);
    // The title is an extra that PinchTab skips, so it can refuse a page but
    // does not add warnings.
    const heading = await assessInjection(title, budget);
    const found = [
      ...phrases.map(({ id }) => id),
      ...page.categories,
      ...(heading.blocked ? heading.categories : []),
    ];
    const rules = [...new Set(found)].join(", ");
    const refused =
      page.blocked ||
      heading.blocked ||
      phrases.some(({ severity }) => severity === "high");
    return {
      untrustedContent,
      idpiNotice,
      ...(rules === ""
        ? {}
        : { idpiWarning: `IDPI scanner matched: ${rules}` }),
      ...(refused ? { blockReason: `${BLOCK_PREFIX}: ${rules}` } : {}),
    };
  } catch (error) {
    if (!(error instanceof ScanLimitError)) throw error;
    return {
      untrustedContent,
      idpiNotice,
      blockReason: `${BLOCK_PREFIX}: ${error.message}`,
    };
  }
}
