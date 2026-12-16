package com.shepherdjerred.thestorm.sndbots.domain.bond;

import com.shepherdjerred.thestorm.sndbots.domain.SndbotsCopy;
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
      SndbotsCopy.bondMilestoneFirstFightTitle(),
      SndbotsCopy.bondMilestoneFirstFightRequirement(),
      Tier.BASIC),
  HELD_THE_LINE(
      "held_the_line",
      SndbotsCopy.bondMilestoneHeldTheLineTitle(),
      SndbotsCopy.bondMilestoneHeldTheLineRequirement(),
      Tier.BASIC),
  WATCH_YOUR_BACK(
      "watch_your_back",
      SndbotsCopy.bondMilestoneWatchYourBackTitle(),
      SndbotsCopy.bondMilestoneWatchYourBackRequirement(),
      Tier.BASIC),
  OBJECTIVE_PARTNER(
      "objective_partner",
      SndbotsCopy.bondMilestoneObjectivePartnerTitle(),
      SndbotsCopy.bondMilestoneObjectivePartnerRequirement(),
      Tier.BASIC),
  THREE_MATCHES(
      "three_matches",
      SndbotsCopy.bondMilestoneThreeMatchesTitle(),
      SndbotsCopy.bondMilestoneThreeMatchesRequirement(),
      Tier.BASIC),
  HOLD_SEVEN(
      "hold_seven",
      SndbotsCopy.bondMilestoneHoldSevenTitle(),
      SndbotsCopy.bondMilestoneHoldSevenRequirement(),
      Tier.HEROIC),
  CLUTCH_SAVIOR(
      "clutch_savior",
      SndbotsCopy.bondMilestoneClutchSaviorTitle(),
      SndbotsCopy.bondMilestoneClutchSaviorRequirement(),
      Tier.HEROIC),
  CLUTCH_VICTORY(
      "clutch_victory",
      SndbotsCopy.bondMilestoneClutchVictoryTitle(),
      SndbotsCopy.bondMilestoneClutchVictoryRequirement(),
      Tier.HEROIC),
  STAND_OF_TEN(
      "stand_of_ten",
      SndbotsCopy.bondMilestoneStandOfTenTitle(),
      SndbotsCopy.bondMilestoneStandOfTenRequirement(),
      Tier.LEGENDARY),
  FIVE_SAVES(
      "five_saves",
      SndbotsCopy.bondMilestoneFiveSavesTitle(),
      SndbotsCopy.bondMilestoneFiveSavesRequirement(),
      Tier.LEGENDARY),
  VETERAN_DUO(
      "veteran_duo",
      SndbotsCopy.bondMilestoneVeteranDuoTitle(),
      SndbotsCopy.bondMilestoneVeteranDuoRequirement(),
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
