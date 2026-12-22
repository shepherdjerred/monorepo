import type { EntityState } from "@shepherdjerred/home-assistant";
import {
  CHRISTMAS_ARRIVAL_END_HOUR,
  CHRISTMAS_ARRIVAL_PLAYLISTS,
  CHRISTMAS_ARRIVAL_SPEAKERS,
  CHRISTMAS_ARRIVAL_START_HOUR,
  type ChristmasPlaylist,
} from "#shared/infra/christmas-music.ts";

const UNAVAILABLE_STATES = new Set(["unavailable", "unknown"]);

export type ChristmasArrivalPlan =
  | { readonly kind: "skip"; readonly reason: string }
  | {
      readonly kind: "play";
      readonly playlist: ChristmasPlaylist;
      readonly speakers: readonly string[];
      readonly speakersToUnjoin: readonly string[];
    };

export type ChristmasArrivalDecisionInput = {
  readonly firstArrival: boolean;
  readonly enabled: boolean;
  readonly localHour: number;
  readonly mediaPlayers: readonly EntityState[];
  readonly recentPlaylistUrls: readonly string[];
  readonly randomValue: number;
};

/**
 * Computes recency-based weights for round-robin-ish random playlist selection.
 *
 * `recentPlaylistUrls` is ordered most-recent first (from completed
 * `welcomeHome` workflow memos). Deduplicating by first occurrence assigns each
 * recently played playlist its distinct recency rank `r`:
 * - `r === 0` (just played last arrival): weight `0` (no back-to-back repeat
 *   when more than one playlist exists)
 * - `r >= 1`: weight `r` (older plays grow linearly more likely)
 * - not in recent history (unplayed): weight `playlists.length * 2` (strongly
 *   favors unplayed playlists until the cycle completes)
 */
export function christmasPlaylistWeights(
  recentPlaylistUrls: readonly string[],
  playlists: readonly ChristmasPlaylist[] = CHRISTMAS_ARRIVAL_PLAYLISTS,
): number[] {
  if (playlists.length <= 1) {
    return playlists.map(() => 1);
  }
  const knownUrls = new Set(playlists.map((playlist) => playlist.url));
  const distinctRecentRank = new Map<string, number>();
  for (const url of recentPlaylistUrls) {
    if (!knownUrls.has(url) || distinctRecentRank.has(url)) continue;
    distinctRecentRank.set(url, distinctRecentRank.size);
  }
  const unplayedWeight = playlists.length * 2;
  return playlists.map(
    (playlist) => distinctRecentRank.get(playlist.url) ?? unplayedWeight,
  );
}

export function pickChristmasArrivalPlaylist(
  randomValue: number,
  recentPlaylistUrls: readonly string[] = [],
  playlists: readonly ChristmasPlaylist[] = CHRISTMAS_ARRIVAL_PLAYLISTS,
): ChristmasPlaylist {
  const first = playlists[0];
  if (first === undefined) {
    throw new Error("CHRISTMAS_ARRIVAL_PLAYLISTS must not be empty");
  }
  const weights = christmasPlaylistWeights(recentPlaylistUrls, playlists);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  if (totalWeight <= 0) {
    return first;
  }

  const bounded = Number.isFinite(randomValue)
    ? Math.min(Math.max(randomValue, 0), 1 - Number.EPSILON)
    : 0;
  let threshold = bounded * totalWeight;
  for (let index = 0; index < playlists.length; index += 1) {
    const weight = weights[index] ?? 0;
    if (weight <= 0) continue;
    threshold -= weight;
    if (threshold < 0) {
      return playlists[index] ?? first;
    }
  }
  return playlists.at(-1) ?? first;
}

function isGroupedSpeaker(player: EntityState): boolean {
  const groupMembers = player.attributes["group_members"];
  return Array.isArray(groupMembers) && groupMembers.length > 1;
}

function isLivingRoomTvActive(player: EntityState): boolean {
  return (
    player.entity_id === "media_player.living_room" &&
    player.attributes["source"] === "TV"
  );
}

/**
 * Decides whether and how to start ambient Christmas music on arrival.
 * - Requires first arrival to an empty house, seasonal flag enabled, and
 *   daytime/evening local hours (07:00–22:00 America/Los_Angeles).
 * - Skips if any media player is already playing so existing audio/TV is never
 *   clobbered.
 * - Targets all currently available indoor Sonos speakers (skipping the living
 *   room Arc if it is on TV input) and picks a playlist using recency-weighted
 *   round-robin randomization.
 */
export function planChristmasArrivalMusic(
  input: ChristmasArrivalDecisionInput,
): ChristmasArrivalPlan {
  if (!input.firstArrival) {
    return { kind: "skip", reason: "not-first-arrival" };
  }
  if (!input.enabled) {
    return { kind: "skip", reason: "disabled" };
  }
  if (
    input.localHour < CHRISTMAS_ARRIVAL_START_HOUR ||
    input.localHour >= CHRISTMAS_ARRIVAL_END_HOUR
  ) {
    return { kind: "skip", reason: "quiet-hours" };
  }
  if (input.mediaPlayers.some((player) => player.state === "playing")) {
    return { kind: "skip", reason: "media-already-playing" };
  }

  const playersById = new Map(
    input.mediaPlayers.map((player) => [player.entity_id, player]),
  );
  const speakers: string[] = [];
  const speakersToUnjoin: string[] = [];

  for (const entityId of CHRISTMAS_ARRIVAL_SPEAKERS) {
    const state = playersById.get(entityId);
    if (state === undefined) continue;
    if (UNAVAILABLE_STATES.has(state.state.trim().toLowerCase())) continue;
    if (isLivingRoomTvActive(state)) continue;
    speakers.push(entityId);
    if (isGroupedSpeaker(state)) {
      speakersToUnjoin.push(entityId);
    }
  }

  if (speakers.length === 0) {
    return { kind: "skip", reason: "no-available-speakers" };
  }

  return {
    kind: "play",
    playlist: pickChristmasArrivalPlaylist(
      input.randomValue,
      input.recentPlaylistUrls,
    ),
    speakers,
    speakersToUnjoin,
  };
}
