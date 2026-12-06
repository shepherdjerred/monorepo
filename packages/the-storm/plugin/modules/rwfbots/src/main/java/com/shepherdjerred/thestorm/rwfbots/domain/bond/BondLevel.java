package com.shepherdjerred.thestorm.rwfbots.domain.bond;

import com.shepherdjerred.thestorm.rwfbots.domain.RwfbotsCopy;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * Relationship ranks between a human player and a bot personality, along with the combat and
 * matchmaking perks each rank unlocks.
 */
public enum BondLevel {
  STRANGER(
      0, RwfbotsCopy.bondLevelStranger(), 0, new Perks(0.0, 1.00, 0, 0.0, 0.0, 0.0, false, false)),
  FAMILIAR(
      1,
      RwfbotsCopy.bondLevelFamiliar(),
      30,
      new Perks(0.30, 1.00, 0, 0.0, 0.0, 0.0, false, false)),
  SQUADMATE(
      2,
      RwfbotsCopy.bondLevelSquadmate(),
      100,
      new Perks(0.50, 0.97, 0, 0.06, 0.05, 0.06, true, false)),
  BATTLE_BUDDY(
      3,
      RwfbotsCopy.bondLevelBattleBuddy(),
      250,
      new Perks(0.70, 0.95, 0, 0.11, 0.09, 0.11, true, true)),
  SWORN_SHIELD(
      4,
      RwfbotsCopy.bondLevelSwornShield(),
      500,
      new Perks(0.90, 0.92, 1, 0.15, 0.12, 0.15, true, true));

  /**
   * Concrete gameplay perks granted by a {@link BondLevel}.
   *
   * @param buddySlotBonus draft weight bonus for returning on the human's team
   * @param incomingDamageMultiplier multiplier applied to incoming damage while in proximity aura
   * @param bonusFuseSeconds extra seconds shaved off bomb fuse work when co-working within aura
   * @param reactionBoostFrac fractional reduction to reaction delay while in proximity aura
   * @param aimBoostFrac fractional reduction to aim error while in proximity aura
   * @param coordinationBoost additive increase to coordination lever while in proximity aura
   * @param sharedKillBurst whether shared kills within proximity trigger a burst effect
   * @param clutchSaveBurst whether clutch saves trigger a burst effect
   */
  public record Perks(
      double buddySlotBonus,
      double incomingDamageMultiplier,
      int bonusFuseSeconds,
      double reactionBoostFrac,
      double aimBoostFrac,
      double coordinationBoost,
      boolean sharedKillBurst,
      boolean clutchSaveBurst) {}

  private final int rank;
  private final String title;
  private final int minPoints;
  private final double buddySlotBonus;
  private final double incomingDamageMultiplier;
  private final int bonusFuseSeconds;
  private final double reactionBoostFrac;
  private final double aimBoostFrac;
  private final double coordinationBoost;
  private final boolean sharedKillBurst;
  private final boolean clutchSaveBurst;

  BondLevel(int rank, String title, int minPoints, Perks perks) {
    this.rank = rank;
    this.title = title;
    this.minPoints = minPoints;
    this.buddySlotBonus = perks.buddySlotBonus();
    this.incomingDamageMultiplier = perks.incomingDamageMultiplier();
    this.bonusFuseSeconds = perks.bonusFuseSeconds();
    this.reactionBoostFrac = perks.reactionBoostFrac();
    this.aimBoostFrac = perks.aimBoostFrac();
    this.coordinationBoost = perks.coordinationBoost();
    this.sharedKillBurst = perks.sharedKillBurst();
    this.clutchSaveBurst = perks.clutchSaveBurst();
  }

  public int rank() {
    return rank;
  }

  public String title() {
    return title;
  }

  public int minPoints() {
    return minPoints;
  }

  public Perks perks() {
    return new Perks(
        buddySlotBonus,
        incomingDamageMultiplier,
        bonusFuseSeconds,
        reactionBoostFrac,
        aimBoostFrac,
        coordinationBoost,
        sharedKillBurst,
        clutchSaveBurst);
  }

  public double buddySlotBonus() {
    return buddySlotBonus;
  }

  public double incomingDamageMultiplier() {
    return incomingDamageMultiplier;
  }

  public int bonusFuseSeconds() {
    return bonusFuseSeconds;
  }

  public double reactionBoostFrac() {
    return reactionBoostFrac;
  }

  public double aimBoostFrac() {
    return aimBoostFrac;
  }

  public double coordinationBoost() {
    return coordinationBoost;
  }

  public boolean sharedKillBurst() {
    return sharedKillBurst;
  }

  public boolean clutchSaveBurst() {
    return clutchSaveBurst;
  }

  /** Resolves the highest bond rank earned by {@code points} and unlocked {@code milestones}. */
  public static BondLevel resolve(int points, Set<BondMilestone> milestones) {
    if (points >= SWORN_SHIELD.minPoints
        && milestones.size() >= 6
        && hasTier(milestones, BondMilestone.Tier.LEGENDARY)) {
      return SWORN_SHIELD;
    }
    if (points >= BATTLE_BUDDY.minPoints
        && milestones.size() >= 4
        && (hasTier(milestones, BondMilestone.Tier.HEROIC)
            || hasTier(milestones, BondMilestone.Tier.LEGENDARY))) {
      return BATTLE_BUDDY;
    }
    if (points >= SQUADMATE.minPoints && milestones.size() >= 2) {
      return SQUADMATE;
    }
    if (points >= FAMILIAR.minPoints && !milestones.isEmpty()) {
      return FAMILIAR;
    }
    return STRANGER;
  }

  /** The next rank above this one, or empty at {@link #SWORN_SHIELD}. */
  public Optional<BondLevel> next() {
    return switch (this) {
      case STRANGER -> Optional.of(FAMILIAR);
      case FAMILIAR -> Optional.of(SQUADMATE);
      case SQUADMATE -> Optional.of(BATTLE_BUDDY);
      case BATTLE_BUDDY -> Optional.of(SWORN_SHIELD);
      case SWORN_SHIELD -> Optional.empty();
    };
  }

  /** Human-readable descriptions of the perks active at this rank. */
  public List<String> perkDescriptions() {
    var descriptions = new ArrayList<String>();
    if (buddySlotBonus > 0) {
      descriptions.add(RwfbotsCopy.bondPerkBuddySlot(Math.round(buddySlotBonus * 100)));
    }
    if (incomingDamageMultiplier < 1.0) {
      var reduction = Math.round((1.0 - incomingDamageMultiplier) * 100);
      descriptions.add(RwfbotsCopy.bondPerkDamageReduction(reduction));
    }
    if (reactionBoostFrac > 0) {
      descriptions.add(
          RwfbotsCopy.bondPerkCombatAura(
              Math.round(reactionBoostFrac * 100),
              Math.round(aimBoostFrac * 100),
              Math.round(coordinationBoost * 100)));
    }
    if (sharedKillBurst) {
      descriptions.add(RwfbotsCopy.bondPerkSharedKillBurst());
    }
    if (clutchSaveBurst) {
      descriptions.add(RwfbotsCopy.bondPerkClutchSaveBurst());
    }
    if (bonusFuseSeconds > 0) {
      descriptions.add(RwfbotsCopy.bondPerkBonusFuse(bonusFuseSeconds));
    }
    return List.copyOf(descriptions);
  }

  /** Looks up a bond level by its persisted numeric {@code rank} (0..4). */
  public static BondLevel byRank(int rank) {
    return switch (rank) {
      case 0 -> STRANGER;
      case 1 -> FAMILIAR;
      case 2 -> SQUADMATE;
      case 3 -> BATTLE_BUDDY;
      case 4 -> SWORN_SHIELD;
      default -> throw new IllegalArgumentException("unknown bond rank: " + rank);
    };
  }

  private static boolean hasTier(Set<BondMilestone> milestones, BondMilestone.Tier tier) {
    for (var milestone : milestones) {
      if (milestone.tier() == tier) {
        return true;
      }
    }
    return false;
  }
}
