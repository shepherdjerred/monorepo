import { createRoot, type Root } from "react-dom/client";
import { z } from "zod";
import type { FeedbackDraft, Rect } from "#domain/schemas.ts";
import {
  OverlayOpenPayloadSchema,
  SubmitResultSchema,
  type OverlayOpenPayload,
  type SubmitFeedbackRequest,
  type SubmitResult,
} from "#shared/messages.ts";
import { OVERLAY_MOUNT_EVENT } from "#shared/storage-keys.ts";
import { FeedbackOverlay } from "./feedback-overlay.tsx";
import { OVERLAY_CSS } from "./styles.ts";

const OVERLAY_GUARD = "__browserFeedbackOverlayInstalled__";
const PENDING_OPEN_KEY = "__browserFeedbackPendingOpen__";
const HOST_TAG = "browser-feedback-host";

const CaptureVisibleResponseSchema = z.object({
  ok: z.boolean(),
  screenshotDataUrl: z.string().optional(),
});

let activeHost: HTMLElement | null = null;
let activeRoot: Root | null = null;
let sharedSheet: CSSStyleSheet | null = null;

function getSharedStylesheet(): CSSStyleSheet | null {
  if (typeof CSSStyleSheet === "undefined") return null;
  if (sharedSheet === null) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(OVERLAY_CSS);
    sharedSheet = sheet;
  }
  return sharedSheet;
}

function unmountOverlay(): void {
  activeRoot?.unmount();
  activeRoot = null;
  activeHost?.remove();
  activeHost = null;
}

function probeElementRect(
  host: HTMLElement,
  clientX: number,
  clientY: number,
): Rect | null {
  const prevPointer = host.style.pointerEvents;
  const prevVisibility = host.style.visibility;
  host.style.pointerEvents = "none";
  host.style.visibility = "hidden";
  const target = document.elementFromPoint(clientX, clientY);
  host.style.pointerEvents = prevPointer;
  host.style.visibility = prevVisibility;
  if (target === null || target === host) return null;
  const box = target.getBoundingClientRect();
  if (box.width < 8 || box.height < 8) return null;
  return {
    x: Math.max(0, Math.round(box.x)),
    y: Math.max(0, Math.round(box.y)),
    width: Math.round(box.width),
    height: Math.round(box.height),
  };
}

async function sendSubmit(
  request: SubmitFeedbackRequest,
): Promise<SubmitResult> {
  const raw: unknown = await chrome.runtime.sendMessage(request);
  const parsed = SubmitResultSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  return {
    ok: false,
    error: "Unexpected response from extension background service.",
    offline: false,
  };
}

async function sendSaveDraft(draft: FeedbackDraft): Promise<void> {
  await chrome.runtime.sendMessage({ type: "bf:save-draft", draft });
}

async function sendCaptureVisible(): Promise<string | null> {
  const raw: unknown = await chrome.runtime.sendMessage({
    type: "bf:capture-visible",
  });
  const parsed = CaptureVisibleResponseSchema.safeParse(raw);
  return parsed.success &&
    parsed.data.ok &&
    parsed.data.screenshotDataUrl !== undefined
    ? parsed.data.screenshotDataUrl
    : null;
}

export function mountFeedbackOverlay(payload: OverlayOpenPayload): void {
  unmountOverlay();

  const host = document.createElement(HOST_TAG);
  host.style.position = "fixed";
  host.style.inset = "0";
  host.style.zIndex = "2147483647";
  host.style.pointerEvents = "none";
  const shadow = host.attachShadow({ mode: "open", delegatesFocus: true });

  const sheet = getSharedStylesheet();
  if (sheet !== null && "adoptedStyleSheets" in shadow) {
    shadow.adoptedStyleSheets = [sheet];
  } else {
    const style = document.createElement("style");
    style.textContent = OVERLAY_CSS;
    shadow.append(style);
  }

  const container = document.createElement("div");
  container.style.pointerEvents = "auto";
  shadow.append(container);
  document.documentElement.append(host);

  const root = createRoot(container);
  activeHost = host;
  activeRoot = root;

  root.render(
    <FeedbackOverlay
      payload={payload}
      onProbeElement={(x, y) => probeElementRect(host, x, y)}
      onClose={unmountOverlay}
      onSubmitRequest={sendSubmit}
      onSaveDraftRequest={sendSaveDraft}
      onCaptureVisibleRequest={sendCaptureVisible}
    />,
  );
}

function installOverlayListener(): void {
  if (Reflect.get(globalThis, OVERLAY_GUARD) === true) return;
  Reflect.set(globalThis, OVERLAY_GUARD, true);

  globalThis.addEventListener(OVERLAY_MOUNT_EVENT, (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const parsed = OverlayOpenPayloadSchema.safeParse(event.detail);
    if (parsed.success) {
      mountFeedbackOverlay(parsed.data);
    }
  });

  const pending: unknown = Reflect.get(globalThis, PENDING_OPEN_KEY);
  if (pending !== undefined) {
    Reflect.deleteProperty(globalThis, PENDING_OPEN_KEY);
    const parsed = OverlayOpenPayloadSchema.safeParse(pending);
    if (parsed.success) {
      mountFeedbackOverlay(parsed.data);
    }
  }
}

installOverlayListener();
