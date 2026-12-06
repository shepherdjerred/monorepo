package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.domain.ActiveAbility;
import org.bukkit.entity.Player;
import org.bukkit.entity.Tameable;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;

/** Applies immediate status, companion, or movement effects when an active ability starts. */
final class AbilityEffects {

  private static final double COMPANION_RADIUS = 16.0;
  private static final double FEAST_RADIUS = 8.0;

  private AbilityEffects() {}

  static void apply(Player player, ActiveAbility ability, int durationSeconds) {
    int ticks = durationSeconds * 20;
    switch (ability.id()) {
      case "super_breaker", "timber_rush", "giga_drill" ->
          player.addPotionEffect(new PotionEffect(PotionEffectType.HASTE, ticks, 1, false, false));
      case "berserk" -> {
        player.addPotionEffect(new PotionEffect(PotionEffectType.HASTE, ticks, 1, false, false));
        player.addPotionEffect(new PotionEffect(PotionEffectType.STRENGTH, ticks, 0, false, false));
      }
      case "wind_fist" -> {
        player.addPotionEffect(new PotionEffect(PotionEffectType.HASTE, ticks, 1, false, false));
        player.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, ticks, 1, false, false));
      }
      case "call_of_the_wild" ->
          buffCompanions(player, ticks, PotionEffectType.SPEED, PotionEffectType.STRENGTH);
      case "guardian_howl" ->
          buffCompanions(player, ticks, PotionEffectType.RESISTANCE, PotionEffectType.REGENERATION);
      case "wind_dash" -> {
        player.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, ticks, 1, false, false));
        var loc = player.getLocation();
        if (loc != null) {
          player.setVelocity(loc.getDirection().multiply(1.1).setY(0.25));
        }
      }
      case "cloud_step" -> {
        player.addPotionEffect(
            new PotionEffect(PotionEffectType.SLOW_FALLING, ticks, 0, false, false));
        player.addPotionEffect(
            new PotionEffect(PotionEffectType.JUMP_BOOST, ticks, 1, false, false));
      }
      case "pathfinders_stride" ->
          player.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, ticks, 1, false, false));
      case "tidal_surge" ->
          player.addPotionEffect(
              new PotionEffect(PotionEffectType.DOLPHINS_GRACE, ticks, 0, false, false));
      case "abyssal_breath" -> {
        player.addPotionEffect(
            new PotionEffect(PotionEffectType.WATER_BREATHING, ticks, 0, false, false));
        player.addPotionEffect(
            new PotionEffect(PotionEffectType.NIGHT_VISION, ticks, 0, false, false));
      }
      case "grand_feast" -> buffNearbyAllies(player, ticks);
      default -> {
        // Passive-boost actives (vein_pulse, tree_feller, serrated_strikes, skull_splitter, etc.)
        // are queried by listeners via AbilityManager.activeAbility.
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

  private static void buffNearbyAllies(Player player, int ticks) {
    player.addPotionEffect(new PotionEffect(PotionEffectType.SATURATION, 40, 0, false, false));
    player.addPotionEffect(
        new PotionEffect(PotionEffectType.REGENERATION, Math.min(ticks, 160), 0, false, false));
    for (var entity : player.getNearbyEntities(FEAST_RADIUS, FEAST_RADIUS, FEAST_RADIUS)) {
      if (entity instanceof Player ally) {
        ally.addPotionEffect(new PotionEffect(PotionEffectType.SATURATION, 40, 0, false, false));
        ally.addPotionEffect(
            new PotionEffect(PotionEffectType.REGENERATION, Math.min(ticks, 160), 0, false, false));
      }
    }
  }
}
