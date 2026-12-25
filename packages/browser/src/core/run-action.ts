import type { ActionInput, ActionResult } from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import {
  isCheckedAction,
  runCheckedAction,
} from "./accessibility/checked-action.ts";
import { executeTabAction } from "./tab-actions.ts";
import { createManagedTab } from "./tabs.ts";
import type { ManagedSession, ManagedTab } from "./types.ts";

/** Runs one action with the checks its request and the tab's refs call for. */
export async function runAction(options: {
  readonly adapter: BrowserEngineAdapter;
  readonly tab: ManagedTab;
  readonly session: ManagedSession;
  readonly tabs: Map<string, ManagedTab>;
  readonly input: ActionInput;
  readonly onError: (url: string, detail: string) => void;
}): Promise<ActionResult> {
  const { adapter, tab, session, tabs, input } = options;
  try {
    if (!isCheckedAction(tab, input)) {
      return await executeTabAction(adapter, tab, session, input);
    }
    return await runCheckedAction({
      tab,
      input,
      sessionHumanize: session.humanize,
      adoptPage: (page) => createManagedTab({ session, page, tabs }).id,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    options.onError(tab.page.url(), `${input.kind} failed: ${reason}`);
    throw error;
  }
}
