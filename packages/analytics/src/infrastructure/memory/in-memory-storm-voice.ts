import { filterWindowEvents, type InMemoryStore } from "./in-memory-store.ts";
import type { StormProductStats } from "#infrastructure/repository.ts";
import { isExcludedStormDistinctId } from "#infrastructure/storm-exclusions.ts";

const STORM_VOICE_EVENTS = new Set([
  "storm_voice_connected",
  "storm_voice_session_ended",
  "storm_voice_group_created",
  "storm_voice_group_joined",
]);

function safeNum(value: unknown): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? num : 0;
}

export function collectStormVoiceStats(options: {
  readonly store: InMemoryStore;
  readonly start: Date;
  readonly now: Date;
  readonly stage: string;
  readonly windowActivePlayers: number;
}): StormProductStats["voiceChat"] {
  const { store, start, now, stage, windowActivePlayers } = options;
  const events = filterWindowEvents(store, {
    start,
    end: now,
    siteKey: "ts-mc",
    source: "minecraft",
    stage,
  }).filter(
    (e) =>
      STORM_VOICE_EVENTS.has(e.event) &&
      !isExcludedStormDistinctId(e.distinctId),
  );

  const connectedPlayers = new Set<string>();
  const speakingPlayers = new Set<string>();
  let connectedSeconds = 0;
  let speakingSeconds = 0;
  let groupsCreated = 0;
  let groupsJoined = 0;

  for (const ev of events) {
    connectedPlayers.add(ev.distinctId);
    switch (ev.event) {
      case "storm_voice_session_ended": {
        const connSec = Math.max(
          0,
          safeNum(ev.properties["connected_seconds"]),
        );
        const speakSec = Math.max(
          0,
          safeNum(ev.properties["speaking_seconds"]),
        );
        connectedSeconds += connSec;
        speakingSeconds += speakSec;
        if (
          ev.properties["spoke"] === true ||
          ev.properties["spoke"] === "true" ||
          speakSec > 0
        ) {
          speakingPlayers.add(ev.distinctId);
        }
        break;
      }
      case "storm_voice_group_created":
        groupsCreated += 1;
        break;
      case "storm_voice_group_joined":
        groupsJoined += 1;
        break;
      default:
        break;
    }
  }

  const adoptionPercent =
    windowActivePlayers === 0
      ? 0
      : Math.min(100, (connectedPlayers.size / windowActivePlayers) * 100);

  return {
    connectedPlayers: connectedPlayers.size,
    adoptionPercent,
    speakingPlayers: speakingPlayers.size,
    connectedHours: connectedSeconds / 3600,
    speakingMinutes: speakingSeconds / 60,
    groupsCreated,
    groupsJoined,
  };
}
