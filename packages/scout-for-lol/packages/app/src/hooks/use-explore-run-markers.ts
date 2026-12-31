import { useCallback, useEffect, useState } from "react";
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

function initialMarkers(): ExploreRunMarker[] {
  return loadExploreRunMarkers(globalThis.localStorage);
}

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
  const [markers, setMarkers] = useState<ExploreRunMarker[]>(initialMarkers);
  const updateMarkers = useCallback(
    (update: (current: ExploreRunMarker[]) => ExploreRunMarker[]) => {
      setMarkers((current) => update(current));
    },
    [],
  );

  useEffect(() => {
    saveExploreRunMarkers(globalThis.localStorage, markers);
  }, [markers]);

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === EXPLORE_RUN_MARKERS_KEY) {
        setMarkers(loadExploreRunMarkers(globalThis.localStorage));
      }
    };
    globalThis.addEventListener("storage", onStorage);
    return () => {
      globalThis.removeEventListener("storage", onStorage);
    };
  }, []);

  // The open chat shows its own failure or answer, so it needs no marker.
  useEffect(() => {
    if (displayedConversationId === null) return;
    updateMarkers((current) =>
      clearVisibleExploreRunMarker(
        clearFailedExploreRunMarker(current, displayedConversationId),
        displayedConversationId,
        displayedMessages ?? NO_MESSAGES,
      ),
    );
  }, [displayedConversationId, displayedMessages, markers, updateMarkers]);

  return { markers, updateMarkers };
}

const NO_MESSAGES: ExploreMessage[] = [];

function transcriptMessages(data: unknown): ExploreMessage[] {
  return ExploreTranscriptSchema.parse(data).messages;
}
