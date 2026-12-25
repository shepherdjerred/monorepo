import type { CDPSession, Page } from "patchright-core";
import type {
  ActionInput,
  ActionResult,
  SubmitOutcome,
} from "#contract/schemas.ts";
import { BrowserOperationError, type ManagedTab } from "#core/types.ts";
import {
  awaitDocumentChange,
  documentChanged,
  PageActivity,
} from "./activity.ts";
import {
  type MainDocument,
  readMainDocument,
  staleElementError,
} from "./cdp.ts";
import { type ActionRun, invalid, performAction } from "./perform-action.ts";
import { findTopmostModal, resolveElement } from "./read-page.ts";
import { openAccessibility } from "./snapshot.ts";

const CHECKED_KINDS = new Set<ActionInput["kind"]>([
  "click",
  "fill",
  "type",
  "press",
  "hover",
  "select",
  "scroll",
  "focus",
]);
/** How long an action may look finished before a late navigation starts. */
const UNDECLARED_SETTLE_MS = 150;
const DECLARED_SETTLE_MS = 1000;
const SUBMIT_SETTLE_MS = 3000;

/** Whether an action must go through the checks in this module. */
export function isCheckedAction(tab: ManagedTab, input: ActionInput): boolean {
  return (
    tab.accessibility !== null ||
    input.checked === true ||
    input.kind === "focus" ||
    input.submit === true ||
    input.waitNav === true
  );
}

function assertSubmitShape(input: ActionInput, hasTarget: boolean): void {
  if (input.submit !== true) return;
  if (input.kind !== "click" && input.kind !== "fill") {
    throw invalid(
      "invalid_submit_action",
      `submit is not available for ${input.kind}`,
    );
  }
  if (input.waitNav === true) {
    throw invalid(
      "invalid_submit_action",
      "submit and waitNav cannot be combined",
    );
  }
  if (input.kind === "click" && input.humanize === true) {
    throw invalid(
      "invalid_submit_action",
      "submit clicks once through the form and cannot be humanized",
    );
  }
  if (!hasTarget) {
    throw invalid("invalid_submit_action", "submit requires an element");
  }
}

function assertShape(input: ActionInput): void {
  if (!CHECKED_KINDS.has(input.kind)) {
    throw invalid(
      "unsupported_action",
      `${input.kind} is not available as a checked action`,
    );
  }
  if (input.force) {
    throw invalid("invalid_action", "a checked action cannot be forced");
  }
  if (input.ref !== undefined && input.selector !== undefined) {
    throw invalid("invalid_action", "give a ref or a selector, not both");
  }
  const hasTarget = input.ref !== undefined || input.selector !== undefined;
  const optionalTarget = input.kind === "press" || input.kind === "scroll";
  assertSubmitShape(input, hasTarget);
  if (!hasTarget && !optionalTarget) {
    throw invalid("invalid_action", `${input.kind} requires a ref or selector`);
  }
}

type Before = {
  readonly document: MainDocument;
  readonly dialogOpen: boolean;
};

async function dialogOpen(cdp: CDPSession, frameId: string): Promise<boolean> {
  return (await findTopmostModal(cdp, frameId)) !== null;
}

/** Whether a dialog is still open; `last` while the document is replaced. */
async function dialogStillOpen(
  run: ActionRun,
  frameId: string,
  last: boolean,
): Promise<boolean> {
  try {
    return await dialogOpen(run.cdp, frameId);
  } catch {
    // The next turn reads the new document.
    return last;
  }
}

async function readSubmitOutcome(
  run: ActionRun,
  activity: PageActivity,
  before: Before,
): Promise<{ readonly outcome: SubmitOutcome; readonly navigated: boolean }> {
  const started = Date.now();
  let signal: SubmitOutcome["signal"] = "no_terminal_change";
  let after = before.document;
  let open = before.dialogOpen;
  for (;;) {
    ({ after } = await awaitDocumentChange({
      cdp: run.cdp,
      activity,
      before: before.document,
      quietMs: 100,
      deadlineMs: run.input.timeoutMs,
    }));
    const navigated = documentChanged(before.document, after);
    if (navigated) {
      signal =
        before.document.url === after.url ? "document_changed" : "url_changed";
      break;
    }
    open = await dialogStillOpen(run, after.frameId, open);
    if (!open && before.dialogOpen) {
      signal = "dialog_closed";
      break;
    }
    if (Date.now() - started >= SUBMIT_SETTLE_MS) break;
    await Bun.sleep(150);
  }
  const navigated = documentChanged(before.document, after);
  if (navigated) await awaitReady(run.page, run.input.timeoutMs);
  return {
    navigated,
    outcome: {
      status: signal === "no_terminal_change" ? "pending" : "succeeded",
      signal,
      dispatch: "acknowledged",
      elapsedMs: Date.now() - started,
      before: { url: before.document.url, dialogOpen: before.dialogOpen },
      after: { url: after.url, dialogOpen: navigated ? false : open },
    },
  };
}

/** Lets a new document parse; one that never does is the site's doing. */
async function awaitReady(page: Page, timeoutMs: number): Promise<void> {
  try {
    await page.waitForLoadState("domcontentloaded", { timeout: timeoutMs });
  } catch {
    // The caller's next snapshot shows whatever did load.
  }
}

function undeclaredNavigation(from: string, to: string): BrowserOperationError {
  return new BrowserOperationError({
    code: "navigation_changed",
    status: 409,
    message: `unexpected page navigation: ${from} -> ${to}`,
    dispatched: true,
    details: {
      url: to,
      hint: "Read the page again. Declare an expected navigation with waitNav or submit.",
    },
  });
}

function wrapFailure(
  error: unknown,
  kind: string,
  dispatched: boolean,
): BrowserOperationError {
  if (error instanceof BrowserOperationError) return error;
  const reason = error instanceof Error ? error.message : String(error);
  return new BrowserOperationError({
    code: dispatched ? "action_unconfirmed" : "action_failed",
    status: 500,
    message: `action ${kind}: ${reason}`,
    retryable: !dispatched,
    dispatched,
    cause: error,
  });
}

/**
 * Runs one action the way a person could, at most once, and says what the page
 * did. Every error states whether the page may have seen any input.
 */
export async function runCheckedAction(options: {
  readonly tab: ManagedTab;
  readonly input: ActionInput;
  readonly sessionHumanize: boolean;
  /** Gives a page this action opened a tab ID and returns it. */
  readonly adoptPage: (page: Page) => string;
}): Promise<ActionResult> {
  const { tab, input } = options;
  assertShape(input);
  const { page } = tab;
  const cdp = await openAccessibility(tab);
  const activity = new PageActivity(page);
  let dispatched = false;
  try {
    const document = await readMainDocument(cdp);
    const target = input.ref ?? input.selector;
    if (input.ref !== undefined && !/^@?e\d+$/iu.test(input.ref.trim())) {
      throw staleElementError(`ref ${input.ref}`);
    }
    const element =
      target === undefined
        ? null
        : await resolveElement(cdp, tab, { target, purpose: "act" });
    const before: Before = {
      document,
      dialogOpen:
        input.submit === true && (await dialogOpen(cdp, document.frameId)),
    };
    const run: ActionRun = {
      cdp,
      page,
      input,
      element,
      humanize: input.humanize ?? options.sessionHumanize,
      markDispatched: () => {
        dispatched = true;
      },
    };
    const warning = await performAction(run);
    const observed = await observe(run, activity, before);
    return {
      ok: true,
      tabId: tab.id,
      kind: input.kind,
      url: page.url(),
      navigated: observed.navigated,
      openedTabIds: activity.popups
        .filter((popup) => !popup.isClosed())
        .map((popup) => options.adoptPage(popup)),
      ...(observed.outcome === undefined
        ? {}
        : { postState: observed.outcome }),
      ...(warning === undefined ? {} : { warning }),
    };
  } catch (error) {
    throw wrapFailure(error, input.kind, dispatched);
  } finally {
    activity.stop();
  }
}

/** Watches the page after the action and rejects what was not declared. */
async function observe(
  run: ActionRun,
  activity: PageActivity,
  before: Before,
): Promise<{
  readonly navigated: boolean;
  readonly outcome?: SubmitOutcome;
}> {
  const { cdp, page, input } = run;
  if (input.submit === true) {
    const submitted = await readSubmitOutcome(run, activity, before);
    assertNoDialog(activity);
    return submitted;
  }
  const { after, changed } = await awaitDocumentChange({
    cdp,
    activity,
    before: before.document,
    quietMs: input.waitNav === true ? DECLARED_SETTLE_MS : UNDECLARED_SETTLE_MS,
    deadlineMs: input.timeoutMs,
  });
  const pending = activity.pendingNavigation();
  if (input.waitNav === true) {
    if (changed) await awaitReady(page, input.timeoutMs);
    assertNoDialog(activity);
    return { navigated: changed };
  }
  if (changed) throw undeclaredNavigation(before.document.url, after.url);
  if (pending !== null) {
    throw undeclaredNavigation(before.document.url, pending);
  }
  assertNoDialog(activity);
  return { navigated: false };
}

function assertNoDialog(activity: PageActivity): void {
  const [kind] = activity.dialogs;
  if (kind === undefined) return;
  // The dialog's text is page content, so only its kind is reported.
  throw new BrowserOperationError({
    code: "dialog_dismissed",
    status: 409,
    message: `The page asked with a JavaScript ${kind} dialog, which was dismissed`,
    dispatched: true,
    details: { dialog: kind },
  });
}
