package com.shepherdjerred.thestorm.rwfbots.domain.bond;

import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

/**
 * Milestones a human player and bot personality can unlock together. Advancing to higher {@link
 * BondLevel} ranks requires both cumulative points and unlocked milestones of appropriate tiers.
 */
public enum BondMilestone {
  FIRST_FIGHT(
      "first_fight",
      "First Fight",
      "Score 2 shared kills, 1 co-objective, or win a match together",
      Tier.BASIC),
  HELD_THE_LINE(
      "held_the_line", "Held the Line", "Defeat 4 enemies in a single stand together", Tier.BASIC),
  WATCH_YOUR_BACK(
      "watch_your_back", "Watch Your Back", "Complete 1 clutch save together", Tier.BASIC),
  OBJECTIVE_PARTNER(
      "objective_partner", "Objective Partner", "Complete 2 bomb objectives together", Tier.BASIC),
  THREE_MATCHES("three_matches", "Regular Squad", "Play 3 matches together", Tier.BASIC),
  HOLD_SEVEN(
      "hold_seven", "Unbroken Line", "Defeat 7 enemies in a single stand together", Tier.HEROIC),
  CLUTCH_SAVIOR("clutch_savior", "Clutch Savior", "Complete 3 clutch saves together", Tier.HEROIC),
  CLUTCH_VICTORY(
      "clutch_victory",
      "Clutch Victory",
      "Win a match together after fighting back outnumbered",
      Tier.HEROIC),
  STAND_OF_TEN(
      "stand_of_ten",
      "Stand of Ten",
      "Defeat 10 enemies in a single stand together",
      Tier.LEGENDARY),
  FIVE_SAVES("five_saves", "Guardian Angel", "Complete 5 clutch saves together", Tier.LEGENDARY),
  VETERAN_DUO(
      "veteran_duo",
      "Veteran Duo",
      "Play 10 matches and score 25 shared kills together",
      Tier.LEGENDARY);

  /** Difficulty tier of a milestone, gating upper bond levels. */
  public enum Tier {
    BASIC,
    HEROIC,
    LEGENDARY
  }

  private static final Map<String, BondMilestone> BY_KEY = buildLookup();

  private final String key;
  private final String title;
  private final String requirement;
  private final Tier tier;

  BondMilestone(String key, String title, String requirement, Tier tier) {
    this.key = key;
    this.title = title;
    this.requirement = requirement;
    this.tier = tier;
  }

  public String key() {
    return key;
  }

  public String title() {
    return title;
  }

  public String requirement() {
    return requirement;
  }

  public Tier tier() {
    return tier;
  }

  /** Looks up a milestone by its persisted {@code key}. */
  public static Optional<BondMilestone> byKey(String key) {
    return Optional.ofNullable(BY_KEY.get(key));
  }

  /** Whether {@code record} satisfies this milestone's criteria. */
  public boolean achievedBy(BondRecord record) {
    return switch (this) {
      case FIRST_FIGHT ->
          record.sharedKills() >= 2 || record.coObjectives() >= 1 || record.winsTogether() >= 1;
      case HELD_THE_LINE -> record.bestStandKills() >= 4;
      case WATCH_YOUR_BACK -> record.clutchSaves() >= 1;
      case OBJECTIVE_PARTNER -> record.coObjectives() >= 2;
      case THREE_MATCHES -> record.matchesTogether() >= 3;
      case HOLD_SEVEN -> record.bestStandKills() >= 7;
      case CLUTCH_SAVIOR -> record.clutchSaves() >= 3;
      case CLUTCH_VICTORY -> record.clutchWins() >= 1;
      case STAND_OF_TEN -> record.bestStandKills() >= 10;
      case FIVE_SAVES -> record.clutchSaves() >= 5;
      case VETERAN_DUO -> record.matchesTogether() >= 10 && record.sharedKills() >= 25;
    };
  }

  private static Map<String, BondMilestone> buildLookup() {
    var map = new HashMap<String, BondMilestone>(values().length);
    for (var milestone : values()) {
      map.put(milestone.key, milestone);
    }
    return Map.copyOf(map);
  }
}
