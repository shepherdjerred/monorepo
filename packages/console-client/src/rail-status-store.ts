import { hiddenConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import { useSyncExternalStore } from "react";
import {
  fetchHubRailSnapshot,
  toRailStatusMap,
  type NormalizedRailStatusMap,
} from "./hub-search.ts";

// Browser-only: Hub's server loads `hub-search.ts`, whose image has no console-ui.

type RailStatusStoreEntry = {
  value: NormalizedRailStatusMap | undefined;
  fetchedAt: number;
  inFlight: boolean;
  readonly listeners: Set<() => void>;
};

const railStatusStores = new Map<string, RailStatusStoreEntry>();

function getRailStatusStore(hubOrigin: string): RailStatusStoreEntry {
  const existing = railStatusStores.get(hubOrigin);
  if (existing !== undefined) return existing;
  const created: RailStatusStoreEntry = {
    value: undefined,
    fetchedAt: 0,
    inFlight: false,
    listeners: new Set(),
  };
  railStatusStores.set(hubOrigin, created);
  return created;
}

async function loadRailStatus(
  hubOrigin: string,
  entry: RailStatusStoreEntry,
): Promise<void> {
  try {
    const snapshot = await fetchHubRailSnapshot(
      hubOrigin === "default" ? {} : { hubOrigin },
    );
    entry.fetchedAt = Date.now();
    entry.value = toRailStatusMap(snapshot?.consoles ?? {});
    if (snapshot === null) hiddenConsoles.keepRecent();
    else hiddenConsoles.set(snapshot.hiddenConsoles ?? []);
  } finally {
    entry.inFlight = false;
    for (const listener of entry.listeners) listener();
  }
}

function triggerRailStatusFetch(
  hubOrigin: string,
  entry: RailStatusStoreEntry,
): void {
  if (!("document" in globalThis)) return;
  if (entry.inFlight) return;
  if (entry.value !== undefined && Date.now() - entry.fetchedAt < 30_000) {
    return;
  }
  entry.inFlight = true;
  void loadRailStatus(hubOrigin, entry);
}

function serverRailStatusSnapshot(): NormalizedRailStatusMap | undefined {
  return;
}

/**
 * Non-blocking browser hook fetching Hub rail status dots for
 * `ConsoleShell["railStatus"]`. Safe in SSR/unit tests without
 * `QueryClientProvider` and silent no-op when Hub is unreachable.
 */
export function useHubRailStatus(
  options: { readonly hubOrigin?: string; readonly enabled?: boolean } = {},
): NormalizedRailStatusMap | undefined {
  const { hubOrigin, enabled = true } = options;
  const key = hubOrigin ?? "default";
  const entry = getRailStatusStore(key);
  return useSyncExternalStore(
    (listener) => {
      entry.listeners.add(listener);
      if (enabled) triggerRailStatusFetch(key, entry);
      return () => {
        entry.listeners.delete(listener);
      };
    },
    () => (enabled ? entry.value : undefined),
    serverRailStatusSnapshot,
  );
}

/** Keeps the switchers' hidden consoles current in a console without rail dots. */
export function useHubHiddenConsoles(): void {
  useHubRailStatus();
}
