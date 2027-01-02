import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ExploreTranscriptSchema,
  type ExploreMessage,
} from "@scout-for-lol/data";
import { EXPLORE_TRANSCRIPT_VERSION } from "#src/hooks/use-explore-conversation.ts";
import {
  EXPLORE_RUN_MARKERS_KEY,
  clearFailedExploreRunMarker,
  clearVisibleExploreRunMarker,
  loadExploreRunMarkers,
  saveExploreRunMarkers,
  type ExploreRunMarker,
} from "#src/lib/explore/explore-run-markers.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

const EMPTY_MARKERS: ExploreRunMarker[] = [];

type MarkerStore = {
  readonly subscribe: (onChange: () => void) => () => void;
  readonly snapshot: () => ExploreRunMarker[];
  readonly update: (
    updater: (current: ExploreRunMarker[]) => ExploreRunMarker[],
  ) => void;
};

function createMarkerStore(): MarkerStore {
  let initialized = false;
  let current: ExploreRunMarker[] = EMPTY_MARKERS;
  const listeners = new Set<() => void>();

  const ensureLoaded = (): ExploreRunMarker[] => {
    if (!initialized) {
      initialized = true;
      current = loadExploreRunMarkers(globalThis.localStorage);
    }
    return current;
  };

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const onStorage = (event: StorageEvent): void => {
    if (event.key !== EXPLORE_RUN_MARKERS_KEY) return;
    initialized = true;
    current = loadExploreRunMarkers(globalThis.localStorage);
    notify();
  };

  return {
    subscribe: (onChange) => {
      if (listeners.size === 0) {
        globalThis.addEventListener("storage", onStorage);
      }
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0) {
          globalThis.removeEventListener("storage", onStorage);
        }
      };
    },
    snapshot: ensureLoaded,
    update: (updater) => {
      const prev = ensureLoaded();
      const next = updater(prev);
      if (next === prev) return;
      current = next;
      saveExploreRunMarkers(globalThis.localStorage, next);
      notify();
    },
  };
}

const markerStore = createMarkerStore();
const serverSnapshot = (): ExploreRunMarker[] => EMPTY_MARKERS;

/** Persist and cross-tab synchronize opaque Explore run status markers. */
export function useExploreRunMarkers(displayedConversationId: string | null) {
  const trpc = useTRPC();
  // Whatever the page has loaded: this watches the open chat, never fetches it.
  const { data: displayedMessages } = useQuery({
    ...trpc.explore.get.queryOptions({
      conversationId: displayedConversationId ?? "",
      version: EXPLORE_TRANSCRIPT_VERSION,
    }),
    enabled: false,
    select: transcriptMessages,
  });
  const markers = useSyncExternalStore(
    markerStore.subscribe,
    markerStore.snapshot,
    serverSnapshot,
  );
  const updateMarkers = useCallback(
    (update: (current: ExploreRunMarker[]) => ExploreRunMarker[]) => {
      markerStore.update(update);
    },
    [],
  );

  // The open chat shows its own failure or answer, so it needs no marker.
  useEffect(() => {
    if (displayedConversationId === null) return;
    markerStore.update((current) =>
      clearVisibleExploreRunMarker(
        clearFailedExploreRunMarker(current, displayedConversationId),
        displayedConversationId,
        displayedMessages ?? NO_MESSAGES,
      ),
    );
  }, [displayedConversationId, displayedMessages, markers]);

  return { markers, updateMarkers };
}

const NO_MESSAGES: ExploreMessage[] = [];

function transcriptMessages(data: unknown): ExploreMessage[] {
  return ExploreTranscriptSchema.parse(data).messages;
}
