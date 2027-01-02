import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ElementHandle, Locator } from "patchright-core";
import { z } from "zod";
import type {
  FillSecretInput,
  FillSecretResult,
  ResolveVaultFieldRequest,
  SecretField,
} from "#contract/secret-fill-schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import { BrowserPolicyError } from "#security/policy.ts";
import {
  assertElementSemantics,
  CARD_OR_TOTP_FIELDS,
  type InspectedElement,
  inspectElementIsolated,
  matchSelectOption,
} from "./secret-fill-validate.ts";
import {
  assertSessionCleanForSecret,
  recordRedactedSecret,
  scrubLockedText,
} from "./secret-state.ts";
import { activeTarget } from "./tab-actions.ts";
import {
  BrowserOperationError,
  type ManagedSession,
  type ManagedTab,
  type SecretFillConfig,
} from "./types.ts";

const VaultConfigFileSchema = z.object({
  fillSocketPath: z.string().min(1),
  tokenPath: z.string().min(1),
});

const VaultResolveResponseSchema = z.object({
  ok: z.literal(true),
  value: z.string(),
  sensitive: z.boolean(),
});

const VaultErrorResponseSchema = z.object({
  error: z.string().min(1).optional(),
});

function markFilledNode(node: unknown): void {
  if (node === null || typeof node !== "object") return;
  let set: unknown = Reflect.get(globalThis, "__irisFilledNodes");
  if (!(set instanceof WeakSet)) {
    set = new WeakSet();
    Reflect.set(globalThis, "__irisFilledNodes", set);
  }
  if (set instanceof WeakSet) set.add(node);
}

function focusAndSelectNode(node: unknown): void {
  if (node === null || typeof node !== "object") return;
  const focusFn: unknown = Reflect.get(node, "focus");
  if (typeof focusFn === "function") Reflect.apply(focusFn, node, []);
  const selectFn: unknown = Reflect.get(node, "select");
  if (typeof selectFn === "function") Reflect.apply(selectFn, node, []);
}

const tokenCache = new Map<string, string>();

export async function loadSecretFillConfig(
  baseDir: string,
): Promise<SecretFillConfig | undefined> {
  const configPath = path.join(baseDir, "vault.json");
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch {
    return undefined;
  }
  const parsed = VaultConfigFileSchema.parse(JSON.parse(raw));
  return {
    fillSocketPath: parsed.fillSocketPath,
    tokenPath: parsed.tokenPath,
  };
}

async function readVaultToken(
  tokenPath: string,
  forceReload: boolean,
): Promise<string> {
  if (!forceReload) {
    const cached = tokenCache.get(tokenPath);
    if (cached !== undefined) return cached;
  }
  const rawToken = await readFile(tokenPath, "utf8");
  const token = rawToken.trim();
  if (token.length === 0) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      "Browser vault fill token file is empty",
    );
  }
  tokenCache.set(tokenPath, token);
  return token;
}

async function resolveFieldFromVault(
  config: SecretFillConfig,
  payload: ResolveVaultFieldRequest,
): Promise<{ readonly value: string; readonly sensitive: boolean }> {
  const send = async (forceReload: boolean): Promise<Response> => {
    const token = await readVaultToken(config.tokenPath, forceReload);
    return fetch("http://iris-vault/v1/resolve-field", {
      unix: config.fillSocketPath,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Iris-Browser-Token": token,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
  };

  let res = await send(false);
  if (res.status === 401) {
    res = await send(true);
  }
  if (!res.ok) {
    let reason = `Vault rejected secret fill (HTTP ${String(res.status)})`;
    try {
      const errParsed = VaultErrorResponseSchema.safeParse(await res.json());
      if (errParsed.success && errParsed.data.error !== undefined) {
        reason = errParsed.data.error;
      }
    } catch {
      // Keep sanitized default reason.
    }
    throw new BrowserPolicyError("FORBIDDEN", reason);
  }
  const parsed = VaultResolveResponseSchema.parse(await res.json());
  return { value: parsed.value, sensitive: parsed.sensitive };
}

async function withTabFillLock<T>(
  session: ManagedSession,
  tabId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = session.secretState.fillLocks.get(tabId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  session.secretState.fillLocks.set(tabId, current);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (session.secretState.fillLocks.get(tabId) === current) {
      session.secretState.fillLocks.delete(tabId);
    }
  }
}

async function injectSanitized(options: {
  readonly locator: Locator;
  readonly handle: ElementHandle;
  readonly inspected: InspectedElement;
  readonly field: SecretField;
  readonly value: string;
  readonly crossOriginFrame: boolean;
  readonly timeoutMs: number;
}): Promise<void> {
  const {
    locator,
    handle,
    inspected,
    field,
    value,
    crossOriginFrame,
    timeoutMs,
  } = options;
  if (inspected.tagName === "select") {
    const matched = matchSelectOption(field, value, inspected.selectOptions);
    if (matched === null) {
      throw new BrowserOperationError({
        code: "option_not_found",
        status: 422,
        message: `No matching <select> option found for field "${field}"`,
        dispatched: false,
      });
    }
    try {
      await locator.selectOption(matched, { timeout: timeoutMs });
    } catch {
      throw new BrowserOperationError({
        code: "fill_failed",
        status: 500,
        message: `Failed to select option for field "${field}"`,
        dispatched: true,
      });
    }
    return;
  }

  const useKeystrokes = CARD_OR_TOTP_FIELDS.has(field) || crossOriginFrame;
  try {
    if (useKeystrokes) {
      await locator.click({ timeout: timeoutMs });
      await handle.evaluate(focusAndSelectNode, undefined, undefined, true);
      await locator.pressSequentially(value, { delay: 20, timeout: timeoutMs });
    } else {
      await locator.fill(value, { timeout: timeoutMs });
    }
  } catch {
    throw new BrowserOperationError({
      code: "fill_failed",
      status: 500,
      message: `Failed to inject value for field "${field}"`,
      dispatched: true,
    });
  }
}

async function resolveUniqueTarget(
  adapter: BrowserEngineAdapter,
  tab: ManagedTab,
  input: FillSecretInput,
): Promise<{ readonly locator: Locator; readonly handle: ElementHandle }> {
  const locator = adapter.resolveLocator(activeTarget(tab), input);
  const matchCount = await locator.count();
  if (matchCount !== 1) {
    throw new BrowserOperationError({
      code: matchCount === 0 ? "element_not_found" : "ambiguous_target",
      status: matchCount === 0 ? 404 : 400,
      message:
        matchCount === 0
          ? "Target element for fill-secret was not found"
          : `Target selector matched ${String(matchCount)} elements; fill-secret requires exactly 1`,
      dispatched: false,
    });
  }
  const handle = await locator.elementHandle({ timeout: input.timeoutMs });
  return { locator, handle };
}

export async function executeFillSecret(options: {
  readonly hostKind: "cluster" | "workstation";
  readonly secretFill: SecretFillConfig | undefined;
  readonly adapter: BrowserEngineAdapter;
  readonly tab: ManagedTab;
  readonly session: ManagedSession;
  readonly input: FillSecretInput;
}): Promise<FillSecretResult> {
  const { hostKind, secretFill, adapter, tab, session, input } = options;
  if (hostKind !== "workstation" || secretFill === undefined) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      "Secret fill is disabled on this browser daemon (only enabled on workstation hosts configured with iris-vault)",
    );
  }
  if (input.ref === undefined && input.selector === undefined) {
    throw new BrowserOperationError({
      code: "invalid_target",
      status: 400,
      message: "fill-secret requires either ref or selector",
      dispatched: false,
    });
  }

  const allowInsecure = secretFill.allowInsecureLocalhostForTest === true;

  return withTabFillLock(session, tab.id, async () => {
    assertSessionCleanForSecret(session, tab);
    const { locator, handle } = await resolveUniqueTarget(adapter, tab, input);
    try {
      const topUrl = tab.page.url();
      const ownerFrame = await handle.ownerFrame();
      const frameUrl = ownerFrame?.url() ?? "";
      const inspected = await inspectElementIsolated(handle);
      assertElementSemantics({
        field: input.field,
        element: inspected,
        topUrl,
        frameUrl,
        allowInsecureLocalhost: allowInsecure,
      });

      const resolved = await resolveFieldFromVault(secretFill, {
        leaseId: input.leaseId,
        tabId: tab.id,
        sessionId: session.id,
        currentTopUrl: topUrl,
        currentFrameUrl: frameUrl,
        field: input.field,
        elementMeta: {
          tagName: inspected.tagName,
          inputType: inspected.inputType,
          autocomplete: inspected.autocomplete,
          name: inspected.name,
          id: inspected.id,
          ariaLabel: inspected.ariaLabel,
          placeholder: inspected.placeholder,
          inputMode: inspected.inputMode,
          formMethod: inspected.formMethod,
          formAction: inspected.formAction,
        },
      });

      session.secretState.secretLocked = true;
      tab.networkLog.length = 0;
      if (resolved.sensitive) {
        recordRedactedSecret(session, resolved.value);
      }

      const reTopUrl = tab.page.url();
      const reOwnerFrame = await handle.ownerFrame();
      const reFrameUrl = reOwnerFrame?.url() ?? "";
      const reInspected = await inspectElementIsolated(handle);
      if (
        reTopUrl !== topUrl ||
        reFrameUrl !== frameUrl ||
        reInspected.tagName !== inspected.tagName ||
        reInspected.inputType !== inspected.inputType ||
        reInspected.formAction !== inspected.formAction
      ) {
        throw new BrowserOperationError({
          code: "page_changed",
          status: 409,
          message:
            "Target element or page URL changed during secret resolution; aborted without filling",
          dispatched: false,
        });
      }

      await handle.evaluate(markFilledNode, undefined, undefined, true);
      const crossOriginFrame =
        new URL(frameUrl).origin !== new URL(topUrl).origin;
      await injectSanitized({
        locator,
        handle,
        inspected: reInspected,
        field: input.field,
        value: resolved.value,
        crossOriginFrame,
        timeoutMs: input.timeoutMs,
      });

      return {
        ok: true,
        tabId: tab.id,
        field: input.field,
        url: scrubLockedText(session, tab.page.url()),
      };
    } finally {
      await handle.dispose().catch(() => {
        return;
      });
    }
  });
}
