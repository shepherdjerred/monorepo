import {
  outcomeMayBeElsewhere,
  type PromotionActionResult,
} from "#activities/promotion/access/action-result.ts";
import type { PromotionBrowser } from "#activities/promotion/browser.ts";
import type { PromotionTaskJournal } from "./task.ts";

/** Performs one publishing action, recorded before the page sees it. */
export async function performPromotionMutation(
  input: { browser: PromotionBrowser; journal: PromotionTaskJournal },
  body: {
    kind: string;
    ref?: string | undefined;
    selector?: string | undefined;
    text?: string | undefined;
    value?: string | undefined;
    submit?: boolean | undefined;
  },
): Promise<PromotionActionResult> {
  const { browser, journal } = input;
  const text = body.text ?? body.value;
  const entersText = text !== undefined && ["fill", "type"].includes(body.kind);
  if (entersText)
    await journal.beforeMutation({
      key: body.ref ?? body.selector ?? "input",
      text,
    });
  // Entering text cannot publish by itself, but submitting it can.
  if (!entersText || body.submit === true) await journal.beforeMutation();
  try {
    const result = await browser.action(body);
    if (outcomeMayBeElsewhere(result)) journal.mutationFailed();
    return result;
  } catch (error: unknown) {
    journal.mutationFailed();
    throw error;
  }
}
