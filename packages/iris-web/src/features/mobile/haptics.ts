import { appHaptic, isIrisApp } from "#src/sync/ios-bridge.ts";
import { prefersReducedMotion } from "#src/sync/view-transitions.ts";

export type HapticKind = "light" | "medium";

export function triggerSendErrorHaptic(): void {
  if (isIrisApp() && !prefersReducedMotion()) appHaptic("error");
}

const MEDIUM_SECOND_TICK_MS = 35;

let cachedHapticLabel: HTMLLabelElement | null = null;

function supportsSwitchHaptics(): boolean {
  if (typeof document === "undefined") return false;
  if (
    typeof HTMLInputElement === "undefined" ||
    !("switch" in HTMLInputElement.prototype)
  ) {
    return false;
  }
  if (
    typeof globalThis.matchMedia !== "function" ||
    !globalThis.matchMedia("(pointer: coarse)").matches
  ) {
    return false;
  }
  return !prefersReducedMotion();
}

function ensureHapticLabel(): HTMLLabelElement | null {
  if (cachedHapticLabel?.isConnected === true) {
    return cachedHapticLabel;
  }
  try {
    const label = document.createElement("label");
    label.setAttribute("aria-hidden", "true");
    label.style.position = "fixed";
    label.style.inlineSize = "1px";
    label.style.blockSize = "1px";
    label.style.opacity = "0";
    label.style.pointerEvents = "none";
    label.style.overflow = "hidden";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute("switch", "");
    input.tabIndex = -1;
    input.setAttribute("aria-hidden", "true");

    label.append(input);
    document.body.append(label);
    cachedHapticLabel = label;
    return label;
  } catch {
    return null;
  }
}

function clickHapticLabel(label: HTMLLabelElement): void {
  try {
    label.click();
  } catch {
    /* Ignore blocked or unsupported synthetic clicks. */
  }
}

export function triggerHaptic(kind: HapticKind = "light"): void {
  if (isIrisApp()) {
    if (!prefersReducedMotion()) appHaptic(kind);
    return;
  }
  if (!supportsSwitchHaptics()) return;
  const label = ensureHapticLabel();
  if (label === null) return;
  clickHapticLabel(label);
  if (kind === "medium") {
    globalThis.setTimeout(() => {
      if (label.isConnected) clickHapticLabel(label);
    }, MEDIUM_SECOND_TICK_MS);
  }
}
