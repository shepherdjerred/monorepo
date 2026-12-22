import { isTrackingBlocked } from "@shepherdjerred/analytics-client/shared";
import { z } from "zod";
import {
  syncEntryAttribution,
  takeEntryAttribution,
} from "#src/lib/entry-attribution.ts";

const KEY = "scout_install_touch";
const TTL_MS = 30 * 60 * 1000;
const TouchSchema = z.object({
  source: z.literal("pinterest"),
  observedAt: z.number().int().nonnegative(),
  owner: z.string().min(1).nullable(),
});

export type InstallTouchPayload = {
  source?: "pinterest" | undefined;
  observedAt: number;
  entryReferrerDomain?: string | undefined;
  utmSource?: string | undefined;
  utmMedium?: string | undefined;
  utmCampaign?: string | undefined;
};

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
  syncEntryAttribution(owner);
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
    if (owner !== undefined && parsed.data.owner === null) {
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

function takePinterestTouch(
  owner: string,
): { source: "pinterest"; observedAt: number } | undefined {
  const store = storage();
  if (store === undefined) return undefined;
  try {
    const raw = store.getItem(KEY);
    store.removeItem(KEY);
    if (raw === null || blocked()) return undefined;
    const result = TouchSchema.safeParse(JSON.parse(raw));
    if (!result.success || result.data.owner !== owner) return undefined;
    return {
      source: result.data.source,
      observedAt: result.data.observedAt,
    };
  } catch {
    return undefined;
  }
}

/** Consume only after a confirmed session and immediately recheck privacy. */
export function takeInstallTouch(
  owner: string,
): InstallTouchPayload | undefined {
  syncInstallTouch(owner);
  const entry = takeEntryAttribution(owner);
  const pinterestTouch = takePinterestTouch(owner);
  if (pinterestTouch === undefined && entry === undefined) {
    return undefined;
  }
  if (pinterestTouch !== undefined) {
    // Only keep entry UTM fields when they belong to the same Pinterest touch;
    // never blend a different earlier campaign's utm_medium/utm_campaign with
    // source="pinterest".
    const entryMatchesPinterest =
      entry !== undefined &&
      (entry.utmSource === "pinterest" ||
        (entry.utmSource === undefined &&
          entry.entryReferrerDomain !== undefined &&
          (entry.entryReferrerDomain === "pinterest.com" ||
            entry.entryReferrerDomain.endsWith(".pinterest.com") ||
            entry.entryReferrerDomain === "com.pinterest")));
    return entryMatchesPinterest
      ? {
          ...entry,
          ...pinterestTouch,
          observedAt: pinterestTouch.observedAt,
        }
      : {
          source: pinterestTouch.source,
          observedAt: pinterestTouch.observedAt,
        };
  }
  return entry;
}
