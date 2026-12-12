import { isTrackingBlocked } from "@shepherdjerred/analytics-client/shared";
import { z } from "zod";

const KEY = "scout_install_touch";
const TTL_MS = 30 * 60 * 1000;
const TouchSchema = z.object({
  source: z.literal("pinterest"),
  observedAt: z.number().int().nonnegative(),
  owner: z.string().min(1).nullable(),
});

function storage(): Storage | undefined {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
}

function blocked(): boolean {
  return isTrackingBlocked({
    doNotTrack: navigator.doNotTrack,
    windowDoNotTrack: Reflect.get(globalThis, "doNotTrack"),
    globalPrivacyControl: Reflect.get(navigator, "globalPrivacyControl"),
  });
}

/** Bind an anonymous touch to the first account, dropping it on sign-out or switch. */
export function syncInstallTouch(owner: string | undefined): void {
  const store = storage();
  if (store === undefined) return;
  try {
    if (blocked()) {
      store.removeItem(KEY);
      return;
    }
    const raw = store.getItem(KEY);
    if (raw === null) return;
    const parsed = TouchSchema.safeParse(JSON.parse(raw));
    if (
      !parsed.success ||
      parsed.data.observedAt > Date.now() ||
      Date.now() - parsed.data.observedAt > TTL_MS ||
      (parsed.data.owner !== null && parsed.data.owner !== owner)
    ) {
      store.removeItem(KEY);
      return;
    }
    if (parsed.data.owner === null && owner !== undefined) {
      store.setItem(KEY, JSON.stringify({ ...parsed.data, owner }));
    }
  } catch {
    try {
      store.removeItem(KEY);
    } catch {
      /* Storage is unavailable. */
    }
  }
}

/** Consume only after a confirmed session and immediately recheck privacy. */
export function takeInstallTouch(
  owner: string,
): { source: "pinterest"; observedAt: number } | undefined {
  syncInstallTouch(owner);
  const store = storage();
  if (store === undefined) return undefined;
  try {
    const raw = store.getItem(KEY);
    store.removeItem(KEY);
    if (raw === null || blocked()) return undefined;
    const result = TouchSchema.safeParse(JSON.parse(raw));
    if (!result.success || result.data.owner !== owner) return undefined;
    const { source, observedAt } = result.data;
    return { source, observedAt };
  } catch {
    return undefined;
  }
}
