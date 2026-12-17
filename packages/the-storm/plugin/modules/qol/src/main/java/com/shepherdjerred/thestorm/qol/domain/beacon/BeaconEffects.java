package com.shepherdjerred.thestorm.qol.domain.beacon;

import java.util.Map;
import java.util.Objects;
import org.jspecify.annotations.Nullable;

/**
 * Vanilla 26.3's beacon effect rules ({@code BeaconBlockEntity.validateEffects}), keyed by effect
 * id. A vanilla client presets a beacon screen with the stored effects and sends them back on
 * confirm; the server disconnects the player when they are not valid for the beacon's tier, so a
 * beacon that kept effects its pyramid no longer supports kicks whoever confirms it.
 */
public final class BeaconEffects {

  /** The highest pyramid tier. */
  public static final int MAX_TIER = 4;

  // The tier each beacon effect needs; anything else needs an unreachable tier, as in vanilla.
  private static final Map<String, Integer> TIERS =
      Map.of(
          "minecraft:speed", 1,
          "minecraft:haste", 1,
          "minecraft:resistance", 2,
          "minecraft:jump_boost", 2,
          "minecraft:strength", 3,
          "minecraft:regeneration", 4);

  private BeaconEffects() {}

  /**
   * A beacon's chosen effects.
   *
   * @param primary the primary effect id, or null when none is chosen
   * @param secondary the secondary effect id, or null when none is chosen
   */
  public record Selection(@Nullable String primary, @Nullable String secondary) {

    /** No effects. */
    public static final Selection NONE = new Selection(null, null);
  }

  /** Whether vanilla accepts {@code selection} from a beacon with {@code tier} pyramid layers. */
  public static boolean valid(Selection selection, int tier) {
    if (selection.secondary() != null && tier < MAX_TIER) {
      return false;
    }
    var primaryTier = requiredTier(selection.primary());
    var secondaryTier = requiredTier(selection.secondary());
    if (primaryTier > tier || secondaryTier > tier || primaryTier >= MAX_TIER) {
      return false;
    }
    return secondaryTier == 0
        || secondaryTier >= MAX_TIER
        || Objects.equals(selection.primary(), selection.secondary());
  }

  /**
   * The closest selection vanilla accepts at {@code tier}: unchanged when valid, else the primary
   * alone when that is valid, else no effects.
   */
  public static Selection normalize(Selection selection, int tier) {
    if (valid(selection, tier)) {
      return selection;
    }
    var primaryOnly = new Selection(selection.primary(), null);
    return valid(primaryOnly, tier) ? primaryOnly : Selection.NONE;
  }

  private static int requiredTier(@Nullable String effect) {
    if (effect == null) {
      return 0;
    }
    var tier = TIERS.get(effect);
    return tier == null ? Integer.MAX_VALUE : tier;
  }
}
