import { z } from "zod";
import {
  ExploreConversationIdSchema,
  ExploreRunIdSchema,
  type ExploreActiveRun,
  type ExploreMessage,
} from "@scout-for-lol/data";
import { findVisibleExploreRunAnswer } from "#src/lib/explore/explore-run-completion.ts";

export const EXPLORE_RUN_MARKERS_KEY = "scout:explore-run-markers:v1";
const MAX_EXPLORE_RUN_MARKERS = 100;

const ExploreRunMarkerSchema = z
  .object({
    runId: ExploreRunIdSchema,
    conversationId: ExploreConversationIdSchema,
    questionMessageId: z.uuid(),
    leafIdAtStart: z.uuid().nullable(),
    versionCountAtStart: z.number().int().nonnegative().default(0),
    state: z.enum(["running", "completed", "failed"]),
  })
  .strict();

export type ExploreRunMarker = z.infer<typeof ExploreRunMarkerSchema>;

export function createExploreRunMarker(
  summary: Pick<
    ExploreActiveRun,
    | "runId"
    | "conversationId"
    | "questionMessageId"
    | "leafIdAtStart"
    | "versionCountAtStart"
  >,
  state: ExploreRunMarker["state"],
): ExploreRunMarker {
  return ExploreRunMarkerSchema.parse({
    runId: summary.runId,
    conversationId: summary.conversationId,
    questionMessageId: summary.questionMessageId,
    leafIdAtStart: summary.leafIdAtStart,
    versionCountAtStart: summary.versionCountAtStart,
    state,
  });
}

const ExploreRunMarkersSchema = z
  .object({
    version: z.literal(1),
    markers: z.array(ExploreRunMarkerSchema).max(MAX_EXPLORE_RUN_MARKERS),
  })
  .strict();

export function loadExploreRunMarkers(storage: Storage): ExploreRunMarker[] {
  const stored = storage.getItem(EXPLORE_RUN_MARKERS_KEY);
  if (stored === null) return [];
  try {
    const raw: unknown = JSON.parse(stored);
    const parsed = ExploreRunMarkersSchema.safeParse(raw);
    return parsed.success ? parsed.data.markers : [];
  } catch {
    return [];
  }
}

export function saveExploreRunMarkers(
  storage: Storage,
  markers: ExploreRunMarker[],
): void {
  const retained = retainExploreRunMarkers(markers);
  storage.setItem(
    EXPLORE_RUN_MARKERS_KEY,
    JSON.stringify(
      ExploreRunMarkersSchema.parse({ version: 1, markers: retained }),
    ),
  );
}

export function setExploreRunMarker(
  markers: ExploreRunMarker[],
  marker: ExploreRunMarker,
): ExploreRunMarker[] {
  const parsed = ExploreRunMarkerSchema.parse(marker);
  const existing = markers.find(
    (candidate) => candidate.conversationId === parsed.conversationId,
  );
  if (
    existing?.runId === parsed.runId &&
    existing.questionMessageId === parsed.questionMessageId &&
    existing.leafIdAtStart === parsed.leafIdAtStart &&
    existing.versionCountAtStart === parsed.versionCountAtStart &&
    existing.state === parsed.state
  ) {
    return markers;
  }
  return retainExploreRunMarkers([
    ...markers.filter(
      (candidate) => candidate.conversationId !== parsed.conversationId,
    ),
    parsed,
  ]);
}

export function hasRunningExploreRunMarker(
  markers: ExploreRunMarker[],
): boolean {
  return markers.some((marker) => marker.state === "running");
}

/** Drop the oldest settled markers before any marker still believed active. */
function retainExploreRunMarkers(
  markers: ExploreRunMarker[],
): ExploreRunMarker[] {
  let toRemove = Math.max(0, markers.length - MAX_EXPLORE_RUN_MARKERS);
  const retained = markers.filter((marker) => {
    if (toRemove > 0 && marker.state !== "running") {
      toRemove -= 1;
      return false;
    }
    return true;
  });
  // More than 100 live markers violates the backend's five-run cap, but stale
  // local state must still remain writable while active-run discovery repairs
  // it. Keep the newest entries and always retain the marker just appended.
  return retained.slice(-MAX_EXPLORE_RUN_MARKERS);
}

export function clearFailedExploreRunMarker(
  markers: ExploreRunMarker[],
  conversationId: string,
): ExploreRunMarker[] {
  const failed = (marker: ExploreRunMarker): boolean =>
    marker.conversationId === conversationId && marker.state === "failed";
  // The same list when there is nothing to clear, so nothing re-renders.
  return markers.some((marker) => failed(marker))
    ? markers.filter((marker) => !failed(marker))
    : markers;
}

export function clearVisibleExploreRunMarker(
  markers: ExploreRunMarker[],
  conversationId: string,
  messages: ExploreMessage[],
): ExploreRunMarker[] {
  const marker = markers.find(
    (candidate) => candidate.conversationId === conversationId,
  );
  if (marker?.state !== "completed") return markers;
  const answerVisible =
    findVisibleExploreRunAnswer({
      run: marker,
      finalMessageId: null,
      messages,
    }) !== undefined;
  return answerVisible
    ? markers.filter((candidate) => candidate.conversationId !== conversationId)
    : markers;
}
