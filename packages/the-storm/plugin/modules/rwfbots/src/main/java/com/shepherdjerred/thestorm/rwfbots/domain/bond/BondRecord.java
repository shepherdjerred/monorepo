package com.shepherdjerred.thestorm.rwfbots.domain.bond;

import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Persistent relationship record between one human player and one bot personality.
 *
 * @param playerUuid the human player
 * @param personalityId the bot personality
 * @param level current bond rank
 * @param points cumulative bond points
 * @param matchesTogether matches played on the same team
 * @param winsTogether matches won on the same team
 * @param matchesAgainst matches played on opposite teams
 * @param sharedKills cumulative shared kills while allied
 * @param bestStandKills highest enemy kill count achieved in any single stand
 * @param clutchSaves cumulative clutch saves
 * @param coObjectives cumulative shared bomb objectives
 * @param clutchWins cumulative outnumbered comeback wins
 * @param milestones unlocked milestones
 * @param memories retained episodic memories, ranked highest salience first
 * @param firstMet when this pair first met
 * @param lastSeen when this pair last played a match
 */
public record BondRecord(
    UUID playerUuid,
    String personalityId,
    BondLevel level,
    int points,
    int matchesTogether,
    int winsTogether,
    int matchesAgainst,
    int sharedKills,
    int bestStandKills,
    int clutchSaves,
    int coObjectives,
    int clutchWins,
    Set<BondMilestone> milestones,
    List<BondMemory> memories,
    Instant firstMet,
    Instant lastSeen) {

  private record MemoryKey(BondMemory.Kind kind, String mapId) {}

  /**
   * Outcome of settling one match delta into a {@link BondRecord}.
   *
   * @param updated the new immutable bond record
   * @param newlyUnlocked milestones unlocked by this match
   * @param leveledUpTo new bond level if this match increased the pair's rank
   * @param newlyFormedMemories memories added or upgraded by this match
   */
  public record Settlement(
      BondRecord updated,
      List<BondMilestone> newlyUnlocked,
      Optional<BondLevel> leveledUpTo,
      List<BondMemory> newlyFormedMemories) {

    public Settlement {
      newlyUnlocked = List.copyOf(newlyUnlocked);
      newlyFormedMemories = List.copyOf(newlyFormedMemories);
    }
  }

  public BondRecord {
    if (personalityId.isBlank()) {
      throw new IllegalArgumentException("personality id must not be blank");
    }
    requireNonNegative("points", points);
    requireNonNegative("matchesTogether", matchesTogether);
    requireNonNegative("winsTogether", winsTogether);
    requireNonNegative("matchesAgainst", matchesAgainst);
    requireNonNegative("sharedKills", sharedKills);
    requireNonNegative("bestStandKills", bestStandKills);
    requireNonNegative("clutchSaves", clutchSaves);
    requireNonNegative("coObjectives", coObjectives);
    requireNonNegative("clutchWins", clutchWins);
    milestones = Set.copyOf(milestones);
    memories = List.copyOf(memories);
  }

  /** Creates a brand-new stranger record for a pair meeting at {@code now}. */
  public static BondRecord fresh(UUID player, String personalityId, Instant now) {
    return new BondRecord(
        player,
        personalityId,
        BondLevel.STRANGER,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        Set.of(),
        List.of(),
        now,
        now);
  }

  /** Applies {@code delta} to this record, evaluating newly unlocked milestones and rank ups. */
  public Settlement settle(BondMatchDelta delta, Instant now, int maxMemories) {
    if (!delta.playerUuid().equals(playerUuid) || !delta.personalityId().equals(personalityId)) {
      throw new IllegalArgumentException("delta does not match this bond record's pair");
    }
    var candidate = applyDelta(delta, now, maxMemories);
    var unlocked = findNewMilestones(candidate);
    var allMilestones = EnumSet.noneOf(BondMilestone.class);
    allMilestones.addAll(milestones);
    allMilestones.addAll(unlocked);

    var resolved = BondLevel.resolve(candidate.points(), allMilestones);
    var nextLevel = resolved.rank() >= level.rank() ? resolved : level;
    var leveledUp =
        nextLevel.rank() > level.rank() ? Optional.of(nextLevel) : Optional.<BondLevel>empty();

    var updated =
        new BondRecord(
            playerUuid,
            personalityId,
            nextLevel,
            candidate.points(),
            candidate.matchesTogether(),
            candidate.winsTogether(),
            candidate.matchesAgainst(),
            candidate.sharedKills(),
            candidate.bestStandKills(),
            candidate.clutchSaves(),
            candidate.coObjectives(),
            candidate.clutchWins(),
            allMilestones,
            candidate.memories(),
            firstMet,
            candidate.lastSeen());

    var newlyFormed = newlyFormedMemories(memories, candidate.memories(), delta.memories());
    return new Settlement(updated, unlocked, leveledUp, newlyFormed);
  }

  private BondRecord applyDelta(BondMatchDelta delta, Instant now, int maxMemories) {
    var allied = delta.sameTeam();
    var mergedMemories = BondMemory.merge(memories, delta.memories(), maxMemories);
    var nextLastSeen = now.isAfter(lastSeen) ? now : lastSeen;
    return new BondRecord(
        playerUuid,
        personalityId,
        level,
        points + delta.earnedPoints(),
        matchesTogether + (allied ? 1 : 0),
        winsTogether + (allied && delta.wonMatch() ? 1 : 0),
        matchesAgainst + (allied ? 0 : 1),
        sharedKills + delta.sharedKills(),
        Math.max(bestStandKills, delta.bestStandKills()),
        clutchSaves + delta.clutchSaves(),
        coObjectives + delta.coObjectives(),
        clutchWins + (delta.clutchWin() ? 1 : 0),
        milestones,
        mergedMemories,
        firstMet,
        nextLastSeen);
  }

  private List<BondMilestone> findNewMilestones(BondRecord candidate) {
    var unlocked = new ArrayList<BondMilestone>();
    for (var milestone : BondMilestone.values()) {
      if (!milestones.contains(milestone) && milestone.achievedBy(candidate)) {
        unlocked.add(milestone);
      }
    }
    return List.copyOf(unlocked);
  }

  /** Highest-salience retained memory, if any. */
  public Optional<BondMemory> headlineMemory() {
    return memories.isEmpty() ? Optional.empty() : Optional.of(memories.getFirst());
  }

  /** Weight used by match drafting to prioritize returning bonded bots; 0 for strangers. */
  public double draftWeight() {
    if (level.rank() < 1) {
      return 0.0;
    }
    return level.rank() * 2.0 + Math.min(3.0, matchesTogether * 0.25) + 1.0;
  }

  private static List<BondMemory> newlyFormedMemories(
      List<BondMemory> before, List<BondMemory> after, List<BondMemory> added) {
    if (added.isEmpty()) {
      return List.of();
    }
    Map<MemoryKey, BondMemory> priorByKey = new HashMap<>(before.size());
    for (var memory : before) {
      priorByKey.put(new MemoryKey(memory.kind(), memory.mapId()), memory);
    }
    var addedKeys = new HashMap<MemoryKey, Boolean>(added.size());
    for (var memory : added) {
      addedKeys.put(new MemoryKey(memory.kind(), memory.mapId()), Boolean.TRUE);
    }
    var formed = new ArrayList<BondMemory>();
    for (var memory : after) {
      var key = new MemoryKey(memory.kind(), memory.mapId());
      if (!addedKeys.containsKey(key)) {
        continue;
      }
      var prior = priorByKey.get(key);
      if (prior == null
          || memory.salience() > prior.salience()
          || memory.detailCount() > prior.detailCount()) {
        formed.add(memory);
      }
    }
    return List.copyOf(formed);
  }

  private static void requireNonNegative(String name, int value) {
    if (value < 0) {
      throw new IllegalArgumentException(name + " must not be negative: " + value);
    }
  }
}
