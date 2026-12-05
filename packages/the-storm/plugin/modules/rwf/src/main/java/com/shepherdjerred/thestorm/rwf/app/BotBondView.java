package com.shepherdjerred.thestorm.rwf.app;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Read-only view of a player's bonds with RWF bots, for {@code /rwf bonds [bot]}. Provided by the
 * rwfbots module and looked up lazily through {@code Services.find(BotBondView.class)}. Main thread
 * only.
 */
public interface BotBondView {

  /**
   * Summary of a player's bond with one bot personality.
   *
   * @param personalityId stable personality identifier
   * @param displayName the bot's display name
   * @param archetype the bot's playstyle archetype
   * @param level current bond level
   * @param levelTitle display title for the current bond level
   * @param points total bond points earned
   * @param nextLevelPoints points threshold for the next bond level (or {@code <= points} at max)
   * @param matchesTogether matches fought on the same team
   * @param matchesAgainst matches fought on opposing teams
   * @param sharedKills kills earned together with the bot
   * @param bestStandKills best single-stand kill count fought alongside the bot
   * @param clutchSaves times one saved the other at low health
   * @param coObjectives bombs armed or defused together
   * @param clutchWins clutch match wins shared together
   * @param milestones unlocked milestone names
   * @param headlineMemory most notable recorded memory, if any
   */
  record Summary(
      String personalityId,
      String displayName,
      String archetype,
      int level,
      String levelTitle,
      int points,
      int nextLevelPoints,
      int matchesTogether,
      int matchesAgainst,
      int sharedKills,
      int bestStandKills,
      int clutchSaves,
      int coObjectives,
      int clutchWins,
      List<String> milestones,
      Optional<String> headlineMemory) {

    public Summary {
      milestones = List.copyOf(milestones);
    }
  }

  /**
   * One durable memory recorded between a player and a bot.
   *
   * @param kind category of memory
   * @param mapId map where it happened
   * @param description human-readable summary
   * @param recordedAt when it was recorded
   */
  record MemoryLine(String kind, String mapId, String description, Instant recordedAt) {}

  /**
   * Full bond details for one bot personality.
   *
   * @param summary bond progress and counts
   * @param bio personality biography
   * @param perks active proximity perks at the current bond level
   * @param missingMilestones milestones not yet unlocked
   * @param memories durable recorded memories
   */
  record Detail(
      Summary summary,
      String bio,
      List<String> perks,
      List<String> missingMilestones,
      List<MemoryLine> memories) {

    public Detail {
      perks = List.copyOf(perks);
      missingMilestones = List.copyOf(missingMilestones);
      memories = List.copyOf(memories);
    }
  }

  /** Up to {@code limit} bonded bots for {@code player}, strongest bonds first. */
  List<Summary> bondsOf(UUID player, int limit);

  /** Full bond detail for {@code player} and a bot matched by display name or personality ID. */
  Optional<Detail> detail(UUID player, String botNameOrId);

  /** Display names of bots {@code player} has bonded with, for command tab completion. */
  List<String> bondedBotNames(UUID player);
}
