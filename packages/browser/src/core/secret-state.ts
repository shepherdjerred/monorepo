import type { Frame, Page } from "patchright-core";
import type {
  ActionInput,
  ActionResult,
  ConsoleEntry,
  FrameResult,
  PageErrorEntry,
  TabInfo,
} from "#contract/schemas.ts";
import type { TabCleanStatus } from "#contract/secret-fill-schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import { BrowserPolicyError } from "#security/policy.ts";
import { BrowserOperationError, type SecretSessionState } from "./types.ts";

export type SecretCheckSession = {
  readonly id: string;
  readonly profileName: string | null;
  readonly extensionsLoaded: readonly string[];
  readonly recordVideoDir: string | null;
  readonly secretState: SecretSessionState;
};

export type SecretCheckTab = {
  readonly id: string;
  readonly accessibility: unknown;
  readonly activeFrame: { readonly url: () => string } | null;
  readonly page: {
    readonly url: () => string;
    readonly video: () => unknown;
  };
};

const SAFE_LOCKED_KEYS = new Set([
  "Enter",
  "Tab",
  "Shift+Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Space",
  " ",
]);

const ARIA_INPUT_LINE_RE =
  /^([ \t]*-[ \t]+(?:textbox|searchbox|combobox|spinbutton)\b[^\n:]*:)[ \t]+\S[^\n]*$/gmu;

function isFilledNode(node: unknown): boolean {
  if (node === null || typeof node !== "object") return false;
  const set: unknown = Reflect.get(globalThis, "__irisFilledNodes");
  return set instanceof WeakSet && set.has(node);
}

export function createSecretSessionState(): SecretSessionState {
  return {
    evalTainted: false,
    initScriptTainted: false,
    secretLocked: false,
    redactedSecrets: new Set<string>(),
    fillLocks: new Map<string, Promise<void>>(),
  };
}

export function getTabCleanStatus(
  session: SecretCheckSession,
  tab: SecretCheckTab,
): TabCleanStatus {
  const ephemeral = session.profileName === null;
  const extensionsCount = session.extensionsLoaded.length;
  const videoActive =
    session.recordVideoDir !== null || tab.page.video() !== null;
  let reason: string | undefined;

  if (!ephemeral) {
    reason =
      "Persistent profiles cannot be used for secret fill; create a clean ephemeral session";
  } else if (extensionsCount > 0) {
    reason =
      "Sessions with browser extensions loaded cannot be used for secret fill";
  } else if (videoActive) {
    reason =
      "Sessions with video recording enabled cannot be used for secret fill";
  } else if (session.secretState.initScriptTainted) {
    reason =
      "Session has run init scripts; open a fresh session for secret fill";
  } else if (session.secretState.evalTainted) {
    reason =
      "Session has executed custom JavaScript; open a fresh session for secret fill";
  } else if (tab.accessibility !== null) {
    reason =
      "Accessibility-mode snapshots cannot target payment iframes; run standard ARIA snap first";
  }

  return {
    tabId: tab.id,
    sessionId: session.id,
    url: scrubLockedText(session, tab.page.url()),
    activeFrameUrl:
      tab.activeFrame === null
        ? null
        : scrubLockedText(session, tab.activeFrame.url()),
    clean: reason === undefined,
    ephemeral,
    extensionsCount,
    secretLocked: session.secretState.secretLocked,
    ...(reason === undefined ? {} : { reason }),
  };
}

export function assertSessionCleanForSecret(
  session: SecretCheckSession,
  tab: SecretCheckTab,
): void {
  const status = getTabCleanStatus(session, tab);
  if (!status.clean) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      status.reason ?? "Session is not clean for secret fill",
    );
  }
}

export function assertNotSecretLocked(
  session: Pick<SecretCheckSession, "secretState">,
  operation: string,
): void {
  if (!session.secretState.secretLocked) return;
  throw new BrowserPolicyError(
    "FORBIDDEN",
    `Operation "${operation}" is disabled on secret-locked browser sessions`,
  );
}

/**
 * Only records high-entropy full values (length >= 8) to avoid turning short
 * fields (3-digit CVVs, 2-digit expiry months, 5-digit ZIPs) into a redaction
 * oracle. Short fields are protected structurally by unconditional input
 * redaction and screenshot/eval/clipboard blocking.
 */
export function recordRedactedSecret(
  session: Pick<SecretCheckSession, "secretState">,
  rawValue: string,
): void {
  const trimmed = rawValue.trim();
  if (trimmed.length < 8) return;
  const secrets = session.secretState.redactedSecrets;
  secrets.add(trimmed);
  if (rawValue !== trimmed) secrets.add(rawValue);
  const encoded = encodeURIComponent(trimmed);
  if (encoded !== trimmed && encoded.length >= 8) secrets.add(encoded);

  const digitsOnly = trimmed.replaceAll(/\D/gu, "");
  if (digitsOnly.length >= 13 && digitsOnly.length <= 19) {
    secrets.add(digitsOnly);
    const groups4 = digitsOnly.match(/.{1,4}/gu);
    if (groups4 !== null) {
      secrets.add(groups4.join(" "));
      secrets.add(groups4.join("-"));
    }
    if (digitsOnly.length === 15) {
      const amex = `${digitsOnly.slice(0, 4)} ${digitsOnly.slice(4, 10)} ${digitsOnly.slice(10)}`;
      secrets.add(amex);
      secrets.add(amex.replaceAll(" ", "-"));
    }
  }
}

export function scrubLockedText(
  session: Pick<SecretCheckSession, "secretState">,
  text: string,
): string {
  if (
    !session.secretState.secretLocked ||
    session.secretState.redactedSecrets.size === 0 ||
    text.length === 0
  ) {
    return text;
  }
  let out = text;
  const sorted = [...session.secretState.redactedSecrets].sort(
    (a, b) => b.length - a.length,
  );
  for (const secret of sorted) {
    if (out.includes(secret)) {
      out = out.replaceAll(secret, "[REDACTED]");
    }
  }
  return out;
}

export function redactAriaInputsInYaml(
  session: Pick<SecretCheckSession, "secretState">,
  rawAriaYaml: string,
): string {
  if (!session.secretState.secretLocked) return rawAriaYaml;
  const structurallyMasked = rawAriaYaml.replaceAll(
    ARIA_INPUT_LINE_RE,
    '$1 "[REDACTED]"',
  );
  return scrubLockedText(session, structurallyMasked);
}

export function scrubTabInfo(
  session: Pick<SecretCheckSession, "secretState">,
  info: TabInfo,
): TabInfo {
  if (!session.secretState.secretLocked) return info;
  return {
    ...info,
    url: scrubLockedText(session, info.url),
    title: scrubLockedText(session, info.title),
    activeFrameUrl:
      info.activeFrameUrl === null
        ? null
        : scrubLockedText(session, info.activeFrameUrl),
  };
}

export function scrubActionResult(
  session: Pick<SecretCheckSession, "secretState">,
  result: ActionResult,
): ActionResult {
  if (!session.secretState.secretLocked) return result;
  return {
    ...result,
    url: scrubLockedText(session, result.url),
    ...(result.postState === undefined
      ? {}
      : {
          postState: {
            ...result.postState,
            before: {
              ...result.postState.before,
              url: scrubLockedText(session, result.postState.before.url),
            },
            after: {
              ...result.postState.after,
              url: scrubLockedText(session, result.postState.after.url),
            },
          },
        }),
    ...(result.warning === undefined
      ? {}
      : { warning: scrubLockedText(session, result.warning) }),
  };
}

export function scrubFrameResult(
  session: Pick<SecretCheckSession, "secretState">,
  result: FrameResult,
): FrameResult {
  if (!session.secretState.secretLocked) return result;
  return {
    ...result,
    frameUrl: scrubLockedText(session, result.frameUrl),
    frameName: scrubLockedText(session, result.frameName),
    availableFrames: result.availableFrames.map((f) => ({
      name: scrubLockedText(session, f.name),
      url: scrubLockedText(session, f.url),
    })),
  };
}

export function scrubConsoleEntries(
  session: Pick<SecretCheckSession, "secretState">,
  entries: readonly ConsoleEntry[],
): ConsoleEntry[] {
  if (!session.secretState.secretLocked) return [...entries];
  return entries.map((entry) => ({
    ...entry,
    text: scrubLockedText(session, entry.text),
    ...(entry.location === undefined
      ? {}
      : { location: scrubLockedText(session, entry.location) }),
  }));
}

export function scrubErrorEntries(
  session: Pick<SecretCheckSession, "secretState">,
  entries: readonly PageErrorEntry[],
): PageErrorEntry[] {
  if (!session.secretState.secretLocked) return [...entries];
  return entries.map((entry) => ({
    ...entry,
    message: scrubLockedText(session, entry.message),
    ...(entry.stack === undefined
      ? {}
      : { stack: scrubLockedText(session, entry.stack) }),
  }));
}

function isProtectedSecretAction(input: ActionInput): boolean {
  if (
    input.kind === "fill" ||
    input.kind === "type" ||
    input.kind === "select"
  ) {
    return true;
  }
  if (input.kind === "press") {
    const key = (input.key ?? input.text ?? "Enter").trim();
    // Allow Enter on filled inputs so agents can submit forms that lack or
    // intercept a submit button; all other keys stay blocked to prevent
    // editing, selecting, or cursor-probing populated secret fields.
    return key !== "Enter";
  }
  return false;
}

export async function assertSafeLockedAction(options: {
  readonly adapter: BrowserEngineAdapter;
  readonly target: Page | Frame;
  readonly session: Pick<SecretCheckSession, "secretState">;
  readonly input: ActionInput;
}): Promise<void> {
  const { adapter, target, session, input } = options;
  if (!session.secretState.secretLocked) return;

  if (input.kind === "press") {
    const key = (input.key ?? input.text ?? "Enter").trim();
    if (!SAFE_LOCKED_KEYS.has(key)) {
      throw new BrowserPolicyError(
        "FORBIDDEN",
        `Key "${key}" is blocked on secret-locked sessions (only Enter, Tab, Shift+Tab, Escape, arrows, and Space are allowed)`,
      );
    }
  }

  if (
    !isProtectedSecretAction(input) ||
    (input.ref === undefined && input.selector === undefined)
  ) {
    return;
  }
  const loc = adapter.resolveLocator(target, input);
  const handle = await loc.elementHandle({ timeout: 2000 }).catch(() => null);
  if (handle === null) return;
  try {
    const result: unknown = await handle.evaluate(
      isFilledNode,
      undefined,
      undefined,
      true,
    );
    if (result === true) {
      throw new BrowserOperationError({
        code: "secret_node_locked",
        status: 400,
        message:
          "Cannot edit, select, or send keys directly to an element populated by fill-secret",
        dispatched: false,
      });
    }
  } finally {
    await handle.dispose().catch(() => {
      return;
    });
  }
}
