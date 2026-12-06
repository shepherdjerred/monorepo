package com.shepherdjerred.thestorm.rwfbots.domain.bond;

import com.shepherdjerred.thestorm.rwfbots.domain.RwfbotsCopy;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/**
 * One episodic memory shared by a human player and a bot personality.
 *
 * @param id deterministic unique memory identifier
 * @param playerUuid the human player
 * @param personalityId the bot personality
 * @param kind what happened
 * @param salience importance score used to rank and retain memories
 * @param mapId the map on which the event happened
 * @param detailCount numeric magnitude (enemies held off, remaining HP, duel kills, etc.)
 * @param roleTag optional tag distinguishing variants such as {@code NUKE} or {@code BOMB}
 * @param recordedAt when the memory was recorded
 */
public record BondMemory(
    String id,
    UUID playerUuid,
    String personalityId,
    Kind kind,
    int salience,
    String mapId,
    int detailCount,
    String roleTag,
    Instant recordedAt) {

  /** The kinds of memorable moments a bonded pair can share. */
  public enum Kind {
    LAST_STAND,
    CLUTCH_SAVE,
    CO_PLANT,
    CO_DEFUSE,
    CLUTCH_WIN,
    RIVAL_DUEL
  }

  private static final Comparator<BondMemory> RANKING =
      Comparator.comparingInt(BondMemory::salience)
          .reversed()
          .thenComparing(BondMemory::recordedAt, Comparator.reverseOrder())
          .thenComparing(BondMemory::id);

  private record MergeKey(Kind kind, String mapId) {}

  public BondMemory {
    if (id.isBlank()) {
      throw new IllegalArgumentException("memory id must not be blank");
    }
    if (personalityId.isBlank()) {
      throw new IllegalArgumentException("personality id must not be blank");
    }
    if (mapId.isBlank()) {
      throw new IllegalArgumentException("map id must not be blank");
    }
    if (salience < 0) {
      throw new IllegalArgumentException("salience must not be negative: " + salience);
    }
    if (detailCount < 0) {
      throw new IllegalArgumentException("detailCount must not be negative: " + detailCount);
    }
  }

  /** Deterministic identifier for one pair's memory of a given kind on a given map. */
  public static String idFor(UUID playerUuid, String personalityId, Kind kind, String mapId) {
    return playerUuid
        + ":"
        + personalityId
        + ":"
        + kind.name().toLowerCase(Locale.ROOT)
        + ":"
        + mapId;
  }

  /** Deterministic salience score for a memory event. */
  public static int salienceOf(Kind kind, int detailCount, String roleTag) {
    return switch (kind) {
      case LAST_STAND -> 100 + detailCount * 15;
      case CLUTCH_WIN -> 180;
      case CLUTCH_SAVE -> 140 + Math.max(0, 6 - detailCount) * 10;
      case CO_PLANT, CO_DEFUSE -> 120 + ("NUKE".equals(roleTag) ? 30 : 0);
      case RIVAL_DUEL -> 90 + detailCount * 10;
    };
  }

  /** Human-readable summary of this memory for chat and UI displays. */
  public String describe() {
    var mapName = formatMapName(mapId);
    var objective =
        "NUKE".equals(roleTag)
            ? RwfbotsCopy.bondMemoryObjectiveNuke()
            : RwfbotsCopy.bondMemoryObjectiveBomb();
    return switch (kind) {
      case LAST_STAND -> RwfbotsCopy.bondMemoryLastStand(detailCount, mapName);
      case CLUTCH_SAVE -> RwfbotsCopy.bondMemoryClutchSave(detailCount, mapName);
      case CO_PLANT -> RwfbotsCopy.bondMemoryCoPlant(objective, mapName);
      case CO_DEFUSE -> RwfbotsCopy.bondMemoryCoDefuse(objective, mapName);
      case CLUTCH_WIN -> RwfbotsCopy.bondMemoryClutchWin(mapName);
      case RIVAL_DUEL -> RwfbotsCopy.bondMemoryRivalDuel(detailCount, mapName);
    };
  }

  /**
   * Merges {@code existing} and {@code added} memories for one pair: duplicates sharing {@code
   * (kind, mapId)} are combined keeping maximum detail count, maximum salience, and latest
   * timestamp; the result is sorted by salience descending, timestamp descending, id ascending, and
   * capped at {@code maxPerPair}.
   */
  public static List<BondMemory> merge(
      List<BondMemory> existing, List<BondMemory> added, int maxPerPair) {
    if (maxPerPair < 1) {
      throw new IllegalArgumentException("maxPerPair must be at least 1: " + maxPerPair);
    }
    var byKey = new LinkedHashMap<MergeKey, BondMemory>();
    for (var memory : existing) {
      byKey.merge(new MergeKey(memory.kind(), memory.mapId()), memory, BondMemory::combine);
    }
    for (var memory : added) {
      byKey.merge(new MergeKey(memory.kind(), memory.mapId()), memory, BondMemory::combine);
    }
    var ranked = new ArrayList<>(byKey.values());
    ranked.sort(RANKING);
    if (ranked.size() > maxPerPair) {
      return List.copyOf(ranked.subList(0, maxPerPair));
    }
    return List.copyOf(ranked);
  }

  private static BondMemory combine(BondMemory first, BondMemory second) {
    var primary = preferFirst(first, second) ? first : second;
    var latest =
        first.recordedAt().isAfter(second.recordedAt()) ? first.recordedAt() : second.recordedAt();
    return new BondMemory(
        primary.id(),
        primary.playerUuid(),
        primary.personalityId(),
        primary.kind(),
        Math.max(first.salience(), second.salience()),
        primary.mapId(),
        Math.max(first.detailCount(), second.detailCount()),
        primary.roleTag(),
        latest);
  }

  private static boolean preferFirst(BondMemory first, BondMemory second) {
    if (first.salience() != second.salience()) {
      return first.salience() > second.salience();
    }
    return !second.recordedAt().isAfter(first.recordedAt());
  }

  private static String formatMapName(String raw) {
    var result = new StringBuilder(raw.length());
    var capitalizeNext = true;
    for (var i = 0; i < raw.length(); i++) {
      var c = raw.charAt(i);
      if (c == '-' || c == '_' || c == ' ') {
        result.append(' ');
        capitalizeNext = true;
      } else {
        result.append(capitalizeNext ? Character.toUpperCase(c) : c);
        capitalizeNext = false;
      }
    }
    return result.toString();
  }
}
