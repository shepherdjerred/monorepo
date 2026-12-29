import type { Frame, Locator, Page } from "patchright-core";
import sharp from "sharp";
import type {
  ActionInput,
  ActionResult,
  ElementQueryInput,
  FrameInput,
  FrameResult,
  IdpiBlockMode,
  ScreenshotInput,
  ScreenshotResult,
  SnapshotInput,
  SnapshotResult,
} from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import { humanizedClick, humanizedType } from "#engine/humanize.ts";
import {
  computeSnapshotDiff,
  parseAiAriaSnapshot,
  truncateSnapshotText,
} from "#engine/snapshot.ts";
import { applyIdpiGuard } from "#security/idpi.ts";
import { sanitizeUrl } from "#security/policy.ts";
import { addNodeMetadata } from "./node-metadata.ts";
import { refLabels } from "./report-redaction.ts";
import { redactAriaInputsInYaml, scrubLockedText } from "./secret-state.ts";
import {
  BrowserIdpiBlockedError,
  BrowserNotFoundError,
  BrowserOperationError,
  type ManagedSession,
  type ManagedTab,
} from "./types.ts";

/** A snapshot ref; elements inside an iframe carry the frame prefix (`f1e2`). */
export const ELEMENT_REF_RE = /^@?(?:f\d+)?e\d+$/iu;

export function activeTarget(tab: ManagedTab): Page | Frame {
  if (tab.activeFrame !== null && !tab.activeFrame.isDetached()) {
    return tab.activeFrame;
  }
  tab.activeFrame = null;
  return tab.page;
}

function locate(
  adapter: BrowserEngineAdapter,
  tab: ManagedTab,
  input: { ref?: string | undefined; selector?: string | undefined },
): Locator {
  if (input.ref !== undefined && tab.accessibility !== null) {
    throw new BrowserOperationError({
      code: "ref_not_found",
      status: 404,
      message:
        "This tab's refs come from an accessibility snapshot, which this operation cannot use",
    });
  }
  return adapter.resolveLocator(activeTarget(tab), input);
}

async function readRawAria(
  tab: ManagedTab,
  input: SnapshotInput,
): Promise<string> {
  const depthOpt = input.depth === undefined ? {} : { depth: input.depth };
  const target = activeTarget(tab);
  if (input.selector !== undefined) {
    return target
      .locator(input.selector)
      .first()
      .ariaSnapshot({ mode: "ai", ...depthOpt });
  }
  if (tab.activeFrame !== null && !tab.activeFrame.isDetached()) {
    return tab.activeFrame
      .locator("body")
      .ariaSnapshot({ mode: "ai", ...depthOpt });
  }
  return tab.page.ariaSnapshot({ mode: "ai", ...depthOpt });
}

export async function buildTabSnapshot(options: {
  readonly adapter: BrowserEngineAdapter;
  readonly session: ManagedSession;
  readonly tab: ManagedTab;
  readonly input: SnapshotInput;
  readonly idpiMode: IdpiBlockMode;
  readonly extraTrustedDomains: readonly string[];
  readonly onWarning: (url: string, detail: string) => void;
  readonly onBlocked: (url: string, detail: string) => void;
}): Promise<SnapshotResult> {
  const { session, tab, input } = options;
  // Both snapshot kinds name elements e1, e2, ...; only the latest one counts.
  tab.accessibility = null;
  const rawAriaYaml = redactAriaInputsInYaml(
    session,
    await readRawAria(tab, input),
  );
  const parsed = parseAiAriaSnapshot(rawAriaYaml, {
    interactive: input.interactive,
  });
  tab.refLabels = refLabels(parsed.nodes);
  const url = scrubLockedText(session, activeTarget(tab).url());
  let title: string;
  try {
    title = scrubLockedText(session, await tab.page.title());
  } catch {
    title = "";
  }

  const body =
    `@url ${sanitizeUrl(url)}\n@title ${title}\n${parsed.compactText}`.trim();
  const diffed = input.diff
    ? computeSnapshotDiff(tab.lastSnapshotText, body)
    : { text: body, isDiff: false };
  tab.lastSnapshotText = body;

  const bounded = truncateSnapshotText(diffed.text, input.maxChars);
  const guarded = applyIdpiGuard({
    content: bounded.text,
    url,
    tabId: tab.id,
    mode: options.idpiMode,
    extraTrustedDomains: options.extraTrustedDomains,
  });

  if (guarded.idpiWarning !== undefined && !guarded.blocked) {
    options.onWarning(url, guarded.idpiWarning);
  }
  if (guarded.blocked) {
    const reason = guarded.blockReason ?? "snapshot blocked by IDPI scanner";
    options.onBlocked(url, reason);
    throw new BrowserIdpiBlockedError(reason);
  }

  const nodes =
    input.nodeMetadata === true && !session.secretState.secretLocked
      ? await addNodeMetadata(options.adapter, activeTarget(tab), parsed.nodes)
      : [...parsed.nodes];
  return {
    tabId: tab.id,
    url,
    title,
    text: guarded.wrappedContent,
    rawText: bounded.text,
    nodes,
    isDiff: diffed.isDiff,
    truncated: bounded.truncated,
    untrustedContent: guarded.untrustedContent,
    boundaryNonce: guarded.boundaryNonce,
    idpiNotice: guarded.idpiNotice,
    ...(guarded.idpiWarning === undefined
      ? {}
      : { idpiWarning: guarded.idpiWarning }),
  };
}

async function performPointerAction(
  adapter: BrowserEngineAdapter,
  tab: ManagedTab,
  session: ManagedSession,
  input: ActionInput,
): Promise<void> {
  const loc = locate(adapter, tab, input);
  if (input.kind === "click") {
    await ((input.humanize ?? session.humanize) && !input.force
      ? humanizedClick(tab.page, loc, input.timeoutMs)
      : loc.click({ timeout: input.timeoutMs, force: input.force }));
    return;
  }
  if (input.kind === "dblclick") {
    await loc.dblclick({ timeout: input.timeoutMs, force: input.force });
    return;
  }
  if (input.kind === "hover") {
    await loc.hover({ timeout: input.timeoutMs, force: input.force });
    return;
  }
  if (input.kind === "check") {
    await loc.check({ timeout: input.timeoutMs, force: input.force });
    return;
  }
  await loc.uncheck({ timeout: input.timeoutMs, force: input.force });
}

async function performKeyboardOrScrollAction(
  adapter: BrowserEngineAdapter,
  tab: ManagedTab,
  input: ActionInput,
): Promise<boolean> {
  if (input.kind === "scroll") {
    await tab.page.mouse.wheel(input.deltaX ?? 0, input.deltaY ?? 600);
    return true;
  }
  if (input.kind !== "press") return false;
  const key = input.key ?? input.text ?? "Enter";
  await (input.ref !== undefined || input.selector !== undefined
    ? locate(adapter, tab, input).press(key, { timeout: input.timeoutMs })
    : tab.page.keyboard.press(key));
  return true;
}

async function performInputAction(
  adapter: BrowserEngineAdapter,
  tab: ManagedTab,
  session: ManagedSession,
  input: ActionInput,
): Promise<void> {
  if (await performKeyboardOrScrollAction(adapter, tab, input)) return;
  const loc = locate(adapter, tab, input);
  const content = input.text ?? input.value ?? "";
  if (input.kind === "fill") {
    await loc.fill(content, { timeout: input.timeoutMs, force: input.force });
    return;
  }
  if (input.kind === "select") {
    await loc.selectOption(input.value ?? input.text ?? "", {
      timeout: input.timeoutMs,
    });
    return;
  }
  await ((input.humanize ?? session.humanize)
    ? humanizedType(loc, content, input.timeoutMs)
    : loc.pressSequentially(content, { timeout: input.timeoutMs }));
}

export async function executeTabAction(
  adapter: BrowserEngineAdapter,
  tab: ManagedTab,
  session: ManagedSession,
  input: ActionInput,
): Promise<ActionResult> {
  const isPointer =
    input.kind === "click" ||
    input.kind === "dblclick" ||
    input.kind === "hover" ||
    input.kind === "check" ||
    input.kind === "uncheck";
  await (isPointer
    ? performPointerAction(adapter, tab, session, input)
    : performInputAction(adapter, tab, session, input));
  return {
    ok: true,
    tabId: tab.id,
    kind: input.kind,
    url: tab.page.url(),
  };
}

export async function captureTabScreenshot(
  adapter: BrowserEngineAdapter,
  tab: ManagedTab,
  input: ScreenshotInput,
): Promise<ScreenshotResult> {
  const qualityOpt =
    input.quality === undefined || input.format === "png"
      ? {}
      : { quality: input.quality };
  const buffer =
    input.ref !== undefined || input.selector !== undefined
      ? await locate(adapter, tab, input).screenshot({
          type: input.format,
          ...qualityOpt,
          timeout: input.timeoutMs,
        })
      : await tab.page.screenshot({
          fullPage: input.fullPage,
          type: input.format,
          ...qualityOpt,
          timeout: input.timeoutMs,
        });

  const meta = await sharp(buffer).metadata();
  return {
    tabId: tab.id,
    format: input.format,
    width: meta.width,
    height: meta.height,
    dataBase64: buffer.toString("base64"),
  };
}

export async function resolveTargetFrame(
  adapter: BrowserEngineAdapter,
  tab: ManagedTab,
  input: FrameInput,
): Promise<FrameResult> {
  const frames = tab.page.frames();
  const availableFrames = frames.map((f) => ({ name: f.name(), url: f.url() }));

  if (input.target === "main") {
    tab.activeFrame = null;
    return {
      tabId: tab.id,
      frameUrl: tab.page.mainFrame().url(),
      frameName: tab.page.mainFrame().name(),
      availableFrames,
    };
  }

  let matched: Frame | undefined;
  if (tab.accessibility === null && ELEMENT_REF_RE.test(input.target)) {
    const el = await adapter
      .resolveLocator(tab.page, { ref: input.target })
      .elementHandle({ timeout: 5000 });
    matched = (await el.contentFrame()) ?? undefined;
  }
  matched ??= frames.find(
    (frame) =>
      frame.name() === input.target || frame.url().includes(input.target),
  );
  if (matched === undefined) {
    throw new BrowserNotFoundError(
      `Frame "${input.target}" not found among ${String(frames.length)} frame(s)`,
    );
  }
  tab.activeFrame = matched;
  return {
    tabId: tab.id,
    frameUrl: matched.url(),
    frameName: matched.name(),
    availableFrames,
  };
}

export async function queryTabElement(
  adapter: BrowserEngineAdapter,
  tab: ManagedTab,
  input: ElementQueryInput,
): Promise<{
  count: number;
  visible: boolean;
  enabled: boolean;
  attributeValue: string | null;
}> {
  const loc = locate(adapter, tab, input);
  const count = await loc.count();
  if (count === 0) {
    return { count: 0, visible: false, enabled: false, attributeValue: null };
  }
  const first = loc.first();
  let visible: boolean;
  let enabled: boolean;
  let attributeValue: string | null = null;
  try {
    visible = await first.isVisible();
  } catch {
    visible = false;
  }
  try {
    enabled = await first.isEnabled();
  } catch {
    enabled = false;
  }
  if (input.attribute !== undefined) {
    try {
      attributeValue = await first.getAttribute(input.attribute);
    } catch {
      attributeValue = null;
    }
  }
  return { count, visible, enabled, attributeValue };
}
