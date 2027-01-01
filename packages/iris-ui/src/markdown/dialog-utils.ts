import { useSyncExternalStore, type MouseEvent } from "react";
import { detectDocumentDarkTheme } from "#src/markdown/mermaid-theme.ts";

export const LIGHT_DISMISS_ATTRS: Readonly<Record<string, string>> = {
  closedby: "any",
};

export function handleDialogBackdropClick(
  event: MouseEvent<HTMLDialogElement>,
  dialog: HTMLDialogElement | null,
): void {
  if (
    typeof HTMLDialogElement !== "undefined" &&
    "closedBy" in HTMLDialogElement.prototype
  ) {
    return;
  }
  if (dialog === null || event.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  const inside =
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom;
  if (!inside) dialog.close();
}

let colorSchemeVersion = 0;
const colorSchemeListeners = new Set<() => void>();
let detachNativeColorScheme: (() => void) | null = null;

function attachNativeColorScheme(onChange: () => void): (() => void) | null {
  if (
    typeof document === "undefined" ||
    typeof globalThis.matchMedia !== "function"
  ) {
    return null;
  }
  const media = globalThis.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", onChange);
  const meta = document.querySelector('meta[name="color-scheme"]');
  const observer =
    meta === null || typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(onChange);
  if (meta !== null) {
    observer?.observe(meta, {
      attributes: true,
      attributeFilter: ["content"],
    });
  }
  return () => {
    media.removeEventListener("change", onChange);
    observer?.disconnect();
  };
}

function notifyColorSchemeChange(): void {
  colorSchemeVersion += 1;
  for (const listener of colorSchemeListeners) {
    listener();
  }
}

function subscribeColorSchemeStore(onStoreChange: () => void): () => void {
  colorSchemeListeners.add(onStoreChange);
  detachNativeColorScheme ??= attachNativeColorScheme(notifyColorSchemeChange);
  return () => {
    colorSchemeListeners.delete(onStoreChange);
    if (detachNativeColorScheme !== null && colorSchemeListeners.size === 0) {
      detachNativeColorScheme();
      detachNativeColorScheme = null;
    }
  };
}

function getServerDarkMode(): boolean {
  return false;
}

function getColorSchemeVersion(): number {
  return colorSchemeVersion;
}

function getServerColorSchemeVersion(): number {
  return 0;
}

export function useDocumentDarkMode(): boolean {
  return useSyncExternalStore(
    subscribeColorSchemeStore,
    detectDocumentDarkTheme,
    getServerDarkMode,
  );
}

export function useColorSchemeVersion(): number {
  return useSyncExternalStore(
    subscribeColorSchemeStore,
    getColorSchemeVersion,
    getServerColorSchemeVersion,
  );
}
