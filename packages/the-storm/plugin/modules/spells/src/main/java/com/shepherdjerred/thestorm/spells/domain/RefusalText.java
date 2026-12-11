package com.shepherdjerred.thestorm.spells.domain;

import static java.util.stream.Collectors.joining;

import java.time.Duration;
import java.util.Locale;
import java.util.Map;

/** The fixed player-facing wording of each {@link Refusal}. */
public final class RefusalText {

  private RefusalText() {}

  public static String describe(Refusal refusal) {
    return switch (refusal) {
      case Refusal.Disabled() -> SpellsCopy.refusalDisabled();
      case Refusal.TierTooLow(var required, var held) ->
          SpellsCopy.refusalTierTooLow(roman(required), level(held));
      case Refusal.NotLearned() -> SpellsCopy.refusalNotLearned();
      case Refusal.Silenced(var remaining) -> SpellsCopy.refusalSilenced(seconds(remaining));
      case Refusal.OnCooldown(var remaining) -> SpellsCopy.refusalOnCooldown(seconds(remaining));
      case Refusal.MissingReagents(var missing) ->
          SpellsCopy.refusalMissingReagents(reagents(missing));
      case Refusal.NoTarget(var what) -> SpellsCopy.refusalNoTarget(what);
      case Refusal.NoSafeSpot() -> SpellsCopy.refusalNoSafeSpot();
      case Refusal.DestinationLoading() -> SpellsCopy.refusalDestinationLoading();
      case Refusal.NoMark() -> SpellsCopy.refusalNoMark();
      case Refusal.NoWall() -> SpellsCopy.refusalNoWall();
      case Refusal.Loading() -> SpellsCopy.refusalLoading();
      case Refusal.NotYourFocus() -> SpellsCopy.refusalNotYourFocus();
      case Refusal.StaleFocus() -> SpellsCopy.refusalStaleFocus();
      case Refusal.InventoryFull() -> SpellsCopy.refusalInventoryFull();
      case Refusal.SealedWorld() -> SpellsCopy.refusalSealedWorld();
      case Refusal.SealedDestination() -> SpellsCopy.refusalSealedDestination();
      // Spells batch 2
      case Refusal.TooWeak() -> SpellsCopy.refusalTooWeak();
      case Refusal.NoEcho() -> SpellsCopy.refusalNoEcho();
      // Spells batch 4
      case Refusal.InArena() -> SpellsCopy.refusalInArena();
      case Refusal.Aloft() -> SpellsCopy.refusalAloft();
      case Refusal.MarkElsewhere() -> SpellsCopy.refusalMarkElsewhere();
    };
  }

  /** Roman numerals for track tiers I to V. */
  public static String roman(int tier) {
    return switch (tier) {
      case 1 -> "I";
      case 2 -> "II";
      case 3 -> "III";
      case 4 -> "IV";
      case 5 -> "V";
      default -> throw new IllegalArgumentException("tier must be 1..5: " + tier);
    };
  }

  /** "Spellcaster I" style for a held level, "untrained" for zero. */
  private static String level(int held) {
    return held == 0
        ? SpellsCopy.refusalLevelUntrained()
        : SpellsCopy.refusalLevelTier(roman(held));
  }

  /** A duration as whole seconds, rounded up so "0s" is never shown for a remaining wait. */
  public static String seconds(Duration duration) {
    var millis = duration.toMillis();
    var seconds = Math.max(1, (millis + 999) / 1000);
    if (seconds < 60) {
      return seconds + "s";
    }
    var minutes = seconds / 60;
    var rest = seconds % 60;
    return rest == 0 ? minutes + "m" : minutes + "m " + rest + "s";
  }

  /** "15 redstone, 2 lapis lazuli" from material names, in material order. */
  public static String reagents(Map<String, Integer> amounts) {
    return amounts.entrySet().stream()
        .sorted(Map.Entry.comparingByKey())
        .map(entry -> entry.getValue() + " " + materialName(entry.getKey()))
        .collect(joining(", "));
  }

  /** {@code LAPIS_LAZULI} as "lapis lazuli". */
  public static String materialName(String material) {
    return material.toLowerCase(Locale.ROOT).replace('_', ' ');
  }
}
