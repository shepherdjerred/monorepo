/**
 * Lightweight ISOLATED-world bootstrap content script.
 * Tracks right-clicked target elements and snapshots passive page-hook logs
 * on demand without loading React or the annotation overlay until invoked.
 */

import { z } from "zod";
import { mergeNetworkEntries } from "#domain/redaction.ts";
import type {
  ConsoleEntry,
  ElementContext,
  NetworkEntry,
} from "#domain/schemas.ts";
import {
  ContentScriptMessageSchema,
  PageHookSnapshotSchema,
  type ContentSnapshot,
} from "#shared/messages.ts";
import {
  OVERLAY_MOUNT_EVENT,
  PAGE_HOOK_REQUEST_EVENT,
  PAGE_HOOK_RESPONSE_EVENT,
} from "#shared/storage-keys.ts";
import {
  collectPageContext,
  collectPerformanceNetworkEntries,
  extractElementContext,
} from "./element-picker.ts";

const BOOTSTRAP_GUARD = "__browserFeedbackBootstrapInstalled__";
const PENDING_OPEN_KEY = "__browserFeedbackPendingOpen__";

const HookResponseDetailSchema = z.object({
  requestId: z.string(),
  console: z.unknown().optional(),
  network: z.unknown().optional(),
});

function readPageHookSnapshot(timeoutMs = 250): Promise<{
  readonly console: ConsoleEntry[];
  readonly network: NetworkEntry[];
}> {
  return new Promise((resolve) => {
    const requestId = crypto.randomUUID();
    let settled = false;

    const finish = (value: {
      readonly console: ConsoleEntry[];
      readonly network: NetworkEntry[];
    }): void => {
      if (settled) return;
      settled = true;
      globalThis.removeEventListener(PAGE_HOOK_RESPONSE_EVENT, onResponse);
      clearTimeout(timer);
      resolve(value);
    };

    const onResponse = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return;
      const detail = HookResponseDetailSchema.safeParse(event.detail);
      if (!detail.success || detail.data.requestId !== requestId) return;
      const parsed = PageHookSnapshotSchema.safeParse({
        console: detail.data.console ?? [],
        network: detail.data.network ?? [],
      });
      finish(parsed.success ? parsed.data : { console: [], network: [] });
    };

    const timer = setTimeout(() => {
      finish({ console: [], network: [] });
    }, timeoutMs);

    globalThis.addEventListener(PAGE_HOOK_RESPONSE_EVENT, onResponse);
    globalThis.dispatchEvent(
      new CustomEvent(PAGE_HOOK_REQUEST_EVENT, { detail: { requestId } }),
    );
  });
}

function installBootstrap(): void {
  if (Reflect.get(globalThis, BOOTSTRAP_GUARD) === true) return;
  Reflect.set(globalThis, BOOTSTRAP_GUARD, true);

  let lastContextElement: ElementContext | undefined;
  let lastContextTime = 0;

  document.addEventListener(
    "contextmenu",
    (event: MouseEvent) => {
      if (event.target instanceof Element) {
        lastContextElement = extractElementContext(event.target, {
          x: Math.round(event.clientX),
          y: Math.round(event.clientY),
        });
        lastContextTime = Date.now();
      }
    },
    true,
  );

  chrome.runtime.onMessage.addListener(
    (rawMessage: unknown, _sender, sendResponse) => {
      const parsed = ContentScriptMessageSchema.safeParse(rawMessage);
      if (!parsed.success) return false;

      if (parsed.data.type === "bf:collect-snapshot") {
        const pending = new Map<string, Promise<void>>();
        const id = crypto.randomUUID();
        const task = (async () => {
          try {
            const hookSnapshot = await readPageHookSnapshot();
            const perfNetwork = collectPerformanceNetworkEntries();
            const freshElement =
              lastContextElement !== undefined &&
              Date.now() - lastContextTime <= 20_000
                ? lastContextElement
                : undefined;
            const snapshot: ContentSnapshot = {
              page: collectPageContext(freshElement),
              console: hookSnapshot.console,
              network: mergeNetworkEntries(perfNetwork, hookSnapshot.network),
              ...(freshElement === undefined
                ? {}
                : { clickedElement: freshElement }),
            };
            sendResponse(snapshot);
          } catch (error: unknown) {
            console.warn("[browser-feedback] snapshot capture failed:", error);
          } finally {
            pending.delete(id);
          }
        })();
        pending.set(id, task);
        return true;
      }

      Reflect.set(globalThis, PENDING_OPEN_KEY, parsed.data);
      globalThis.dispatchEvent(
        new CustomEvent(OVERLAY_MOUNT_EVENT, { detail: parsed.data }),
      );
      sendResponse({ ok: true });
      return false;
    },
  );
}

installBootstrap();
