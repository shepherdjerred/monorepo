package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.domain.ActiveAbility;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import org.bukkit.entity.Player;
import org.bukkit.entity.Tameable;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;

/** Applies immediate status, companion, or movement effects when an active ability starts. */
final class AbilityEffects {

  private static final double COMPANION_RADIUS = 16.0;
  private static final double FEAST_RADIUS = 8.0;

  /** Potion effects an ability puts on its own user, keyed by ability id. */
  private static final Map<String, List<SelfEffect>> SELF_EFFECTS =
      Map.ofEntries(
          Map.entry("super_breaker", List.of(new SelfEffect(PotionEffectType.HASTE, 1))),
          Map.entry("timber_rush", List.of(new SelfEffect(PotionEffectType.HASTE, 1))),
          Map.entry("giga_drill", List.of(new SelfEffect(PotionEffectType.HASTE, 1))),
          Map.entry(
              "berserk",
              List.of(
                  new SelfEffect(PotionEffectType.HASTE, 1),
                  new SelfEffect(PotionEffectType.STRENGTH, 0))),
          Map.entry(
              "wind_fist",
              List.of(
                  new SelfEffect(PotionEffectType.HASTE, 1),
                  new SelfEffect(PotionEffectType.SPEED, 1))),
          Map.entry("wind_dash", List.of(new SelfEffect(PotionEffectType.SPEED, 1))),
          Map.entry(
              "cloud_step",
              List.of(
                  new SelfEffect(PotionEffectType.SLOW_FALLING, 0),
                  new SelfEffect(PotionEffectType.JUMP_BOOST, 1))),
          Map.entry("pathfinders_stride", List.of(new SelfEffect(PotionEffectType.SPEED, 1))),
          Map.entry("tidal_surge", List.of(new SelfEffect(PotionEffectType.DOLPHINS_GRACE, 0))),
          Map.entry(
              "abyssal_breath",
              List.of(
                  new SelfEffect(PotionEffectType.WATER_BREATHING, 0),
                  new SelfEffect(PotionEffectType.NIGHT_VISION, 0))));

  private record SelfEffect(PotionEffectType type, int amplifier) {
    PotionEffect create(int ticks) {
      return new PotionEffect(type, ticks, amplifier, false, false);
    }

    /** Whether {@code effect} is the hidden, non-ambient effect this ability granted. */
    boolean granted(PotionEffect effect, int abilityTicks) {
      return effect.getAmplifier() == amplifier
          && !effect.isAmbient()
          && !effect.hasParticles()
          && !effect.isInfinite()
          && effect.getDuration() <= abilityTicks;
    }
  }

  private AbilityEffects() {}

  static void apply(
      Player player, ActiveAbility ability, int durationSeconds, Predicate<Player> acceptsFeast) {
    int ticks = durationSeconds * 20;
    for (var effect : SELF_EFFECTS.getOrDefault(ability.id(), List.of())) {
      player.addPotionEffect(effect.create(ticks));
    }
    switch (ability.id()) {
      case "call_of_the_wild" ->
          buffCompanions(player, ticks, PotionEffectType.SPEED, PotionEffectType.STRENGTH);
      case "guardian_howl" ->
          buffCompanions(player, ticks, PotionEffectType.RESISTANCE, PotionEffectType.REGENERATION);
      case "wind_dash" -> {
        var loc = player.getLocation();
        if (loc != null) {
          player.setVelocity(loc.getDirection().multiply(1.1).setY(0.25));
        }
      }
      case "grand_feast" -> buffNearbyAllies(player, ticks, acceptsFeast);
      default -> {
        // Self-buff actives are covered by SELF_EFFECTS; passive-boost actives (vein_pulse,
        // tree_feller, serrated_strikes, skull_splitter, etc.) are queried by listeners via
        // AbilityManager.activeAbility.
      }
    }
  }

  /**
   * Removes the potion effects {@code ability} put on {@code player} when it ends early, leaving
   * beacon, potion, and longer effects of the same type in place.
   */
  static void clear(Player player, ActiveAbility ability, Duration abilityDuration) {
    int abilityTicks = (int) Math.min(Integer.MAX_VALUE, abilityDuration.toMillis() / 50L);
    for (var self : SELF_EFFECTS.getOrDefault(ability.id(), List.of())) {
      var current = player.getPotionEffect(self.type());
      if (current != null && self.granted(current, abilityTicks)) {
        player.removePotionEffect(self.type());
      }
    }
  }

  private static void buffCompanions(
      Player player, int ticks, PotionEffectType first, PotionEffectType second) {
    for (var entity :
        player.getNearbyEntities(COMPANION_RADIUS, COMPANION_RADIUS, COMPANION_RADIUS)) {
      if (entity instanceof Tameable pet && player.equals(pet.getOwner())) {
        pet.addPotionEffect(new PotionEffect(first, ticks, 0, false, false));
        pet.addPotionEffect(new PotionEffect(second, ticks, 0, false, false));
      }
    }
  }

  private static void buffNearbyAllies(Player player, int ticks, Predicate<Player> acceptsFeast) {
    player.addPotionEffect(new PotionEffect(PotionEffectType.SATURATION, 40, 0, false, false));
    player.addPotionEffect(
        new PotionEffect(PotionEffectType.REGENERATION, Math.min(ticks, 160), 0, false, false));
    for (var entity : player.getNearbyEntities(FEAST_RADIUS, FEAST_RADIUS, FEAST_RADIUS)) {
      if (entity instanceof Player ally && acceptsFeast.test(ally)) {
        ally.addPotionEffect(new PotionEffect(PotionEffectType.SATURATION, 40, 0, false, false));
        ally.addPotionEffect(
            new PotionEffect(PotionEffectType.REGENERATION, Math.min(ticks, 160), 0, false, false));
      }
    }
  }
}
