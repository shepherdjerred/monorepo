import type {
  ConsoleEntry,
  EmulationInput,
  EvaluateInput,
  EvaluateResult,
  IdpiBlockMode,
  NetworkEntry,
  NetworkFilter,
  PageErrorEntry,
  WaitInput,
} from "#contract/schemas.ts";
import { truncateSnapshotText } from "#engine/snapshot.ts";
import { applyIdpiGuard } from "#security/idpi.ts";
import {
  scrubConsoleEntries,
  scrubErrorEntries,
  scrubLockedText,
} from "./secret-state.ts";
import { activeTarget } from "./tab-actions.ts";
import {
  BrowserIdpiBlockedError,
  BrowserOperationError,
  type ManagedSession,
  type ManagedTab,
} from "./types.ts";

export async function waitOnTab(
  tab: ManagedTab,
  input: WaitInput,
): Promise<{ ok: boolean }> {
  if (input.loadState !== undefined) {
    await tab.page.waitForLoadState(input.loadState, {
      timeout: input.timeoutMs,
    });
  }
  if (input.selector !== undefined) {
    await activeTarget(tab)
      .locator(input.selector)
      .first()
      .waitFor({ state: "visible", timeout: input.timeoutMs });
  }
  return { ok: true };
}

export async function readTabText(options: {
  readonly session: ManagedSession;
  readonly tab: ManagedTab;
  readonly maxChars: number;
  readonly idpiMode: IdpiBlockMode;
  readonly extraTrustedDomains: readonly string[];
  readonly onBlocked: (url: string, reason: string) => void;
}): Promise<{
  text: string;
  url: string;
  untrustedContent: boolean;
  boundaryNonce: string;
  truncated: boolean;
}> {
  const target = activeTarget(options.tab);
  const raw = scrubLockedText(
    options.session,
    (await target.locator("body").textContent({ timeout: 15_000 })) ?? "",
  );
  const targetUrl = scrubLockedText(options.session, target.url());
  const truncated = truncateSnapshotText(raw.trim(), options.maxChars);
  const guarded = applyIdpiGuard({
    content: truncated.text,
    url: targetUrl,
    tabId: options.tab.id,
    mode: options.idpiMode,
    extraTrustedDomains: options.extraTrustedDomains,
  });
  if (guarded.blocked) {
    const reason = guarded.blockReason ?? "snapshot blocked by IDPI scanner";
    options.onBlocked(targetUrl, reason);
    throw new BrowserIdpiBlockedError(reason);
  }
  return {
    text: guarded.wrappedContent,
    url: targetUrl,
    untrustedContent: guarded.untrustedContent,
    boundaryNonce: guarded.boundaryNonce,
    truncated: truncated.truncated,
  };
}

const PAGE_REPLACED_MESSAGES = [
  "Execution context was destroyed",
  "the page is navigating and changing the content",
];

/** The page was replaced during the operation, so its result is unknown. */
function pageReplaced(
  error: unknown,
  message: string,
): BrowserOperationError | null {
  if (
    !(error instanceof Error) ||
    !PAGE_REPLACED_MESSAGES.some((text) => error.message.includes(text))
  ) {
    return null;
  }
  return new BrowserOperationError({
    code: "page_replaced",
    status: 409,
    message,
    cause: error,
  });
}

export async function readHtml(target: {
  content: () => Promise<string>;
  url: () => string;
}): Promise<{ html: string; url: string }> {
  try {
    return { html: await target.content(), url: target.url() };
  } catch (error) {
    throw (
      pageReplaced(error, "html: the page navigated while it was read") ?? error
    );
  }
}

export async function evaluateOnTab(options: {
  readonly tab: ManagedTab;
  readonly input: EvaluateInput;
  readonly idpiMode: IdpiBlockMode;
  readonly extraTrustedDomains: readonly string[];
}): Promise<EvaluateResult> {
  const target = activeTarget(options.tab);
  let result: unknown;
  try {
    result = await target.evaluate(
      `(async () => (${options.input.expression}))()`,
      undefined,
      undefined,
      false,
    );
  } catch (error) {
    throw (
      pageReplaced(
        error,
        "evaluate: the page navigated while the script ran; it may have taken effect",
      ) ?? error
    );
  }
  const guarded = applyIdpiGuard({
    content: "",
    url: target.url(),
    tabId: options.tab.id,
    mode: options.idpiMode,
    extraTrustedDomains: options.extraTrustedDomains,
  });
  return {
    tabId: options.tab.id,
    result,
    untrustedContent: guarded.untrustedContent,
  };
}

export function filterTabNetwork(
  tab: ManagedTab,
  input: NetworkFilter,
): NetworkEntry[] {
  const filtered = tab.networkLog.filter((entry) => {
    if (
      input.urlContains !== undefined &&
      !entry.url.toLowerCase().includes(input.urlContains.toLowerCase())
    ) {
      return false;
    }
    if (
      input.method !== undefined &&
      entry.method.toUpperCase() !== input.method.toUpperCase()
    ) {
      return false;
    }
    return input.status === undefined || entry.status === input.status;
  });
  const sliced = filtered.slice(-input.limit);
  if (input.clear) tab.networkLog.length = 0;
  return sliced;
}

export function readTabConsole(
  session: ManagedSession,
  tab: ManagedTab,
  clear: boolean,
): ConsoleEntry[] {
  const out = scrubConsoleEntries(session, tab.consoleLog);
  if (clear) tab.consoleLog.length = 0;
  return out;
}

export function readTabErrors(
  session: ManagedSession,
  tab: ManagedTab,
  clear: boolean,
): PageErrorEntry[] {
  const out = scrubErrorEntries(session, tab.pageErrors);
  if (clear) tab.pageErrors.length = 0;
  return out;
}

export async function applyTabEmulation(
  tab: ManagedTab,
  input: EmulationInput,
): Promise<{ ok: boolean }> {
  if (input.viewport !== undefined) {
    await tab.page.setViewportSize(input.viewport);
  }
  if (input.colorScheme !== undefined) {
    await tab.page.emulateMedia({ colorScheme: input.colorScheme });
  }
  return { ok: true };
}
