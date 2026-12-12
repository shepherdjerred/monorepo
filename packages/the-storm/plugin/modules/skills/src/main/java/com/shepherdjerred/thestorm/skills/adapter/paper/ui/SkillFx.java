package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.core.hud.Hud;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import java.util.UUID;
import java.util.function.Function;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Player;

/** Audio and particle feedback for skill abilities, level-ups, gifts, and milestones. */
public final class SkillFx {

  private final Hud hud;
  private final Function<UUID, SkillPreferences> preferencesLookup;

  public SkillFx(Hud hud, Function<UUID, SkillPreferences> preferencesLookup) {
    this.hud = hud;
    this.preferencesLookup = preferencesLookup;
  }

  public void onAbilityReady(Player player) {
    playIfEnabled(player, Sound.BLOCK_NOTE_BLOCK_PLING, 0.7f, 1.35f);
  }

  public void onAbilityActivate(Player player) {
    playIfEnabled(player, Sound.ENTITY_PLAYER_LEVELUP, 0.7f, 1.5f);
    var loc = player.getLocation();
    if (loc != null) {
      player
          .getWorld()
          .spawnParticle(Particle.ENCHANT, loc.add(0.0, 1.0, 0.0), 18, 0.45, 0.5, 0.45, 0.2);
    }
  }

  public void onAbilityEnd(Player player) {
    playIfEnabled(player, Sound.BLOCK_BEACON_DEACTIVATE, 0.5f, 1.4f);
  }

  public void onGracefulRoll(Player player) {
    playIfEnabled(player, Sound.BLOCK_WOOL_FALL, 0.8f, 1.2f);
  }

  public void onLevelUp(Player player, int newLevel) {
    float pitch = Math.min(2.0f, 1.0f + (newLevel % 10) * 0.08f);
    playIfEnabled(player, Sound.BLOCK_NOTE_BLOCK_CHIME, 0.8f, pitch);
    playIfEnabled(player, Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 0.6f, 1.25f);
    spawnRing(player, Particle.HAPPY_VILLAGER, 12, 0.85);
  }

  public void onMilestonePersonal(Player player) {
    playIfEnabled(player, Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.9f, 1.0f);
    var loc = player.getLocation();
    if (loc != null) {
      player
          .getWorld()
          .spawnParticle(Particle.TOTEM_OF_UNDYING, loc.add(0.0, 1.2, 0.0), 24, 0.6, 0.6, 0.6, 0.2);
    }
  }

  public void onMilestoneServer(Player player) {
    playIfEnabled(player, Sound.UI_TOAST_CHALLENGE_COMPLETE, 1.0f, 1.1f);
    var loc = player.getLocation();
    if (loc != null) {
      player
          .getWorld()
          .spawnParticle(Particle.FIREWORK, loc.add(0.0, 1.4, 0.0), 30, 0.7, 0.7, 0.7, 0.15);
    }
  }

  public void onMilestoneGrandmaster(Player listener) {
    playIfEnabled(listener, Sound.UI_TOAST_CHALLENGE_COMPLETE, 1.0f, 0.9f);
    playIfEnabled(listener, Sound.ENTITY_PLAYER_LEVELUP, 0.8f, 0.85f);
  }

  public void onGiftClaimed(Player player) {
    playIfEnabled(player, Sound.ENTITY_PLAYER_LEVELUP, 0.8f, 1.3f);
    spawnRing(player, Particle.HAPPY_VILLAGER, 10, 0.75);
  }

  public void onMenuClick(Player player) {
    playIfEnabled(player, Sound.UI_BUTTON_CLICK, 0.5f, 1.1f);
  }

  private void playIfEnabled(Player player, Sound sound, float volume, float pitch) {
    var loc = player.getLocation();
    if (loc != null
        && hud.sounds(player.getUniqueId())
        && preferencesLookup.apply(player.getUniqueId()).soundsEnabled()) {
      player.playSound(loc, sound, volume, pitch);
    }
  }

  private static void spawnRing(Player player, Particle particle, int points, double radius) {
    var loc = player.getLocation();
    if (loc == null) {
      return;
    }
    var base = loc.add(0.0, 1.0, 0.0);
    var world = player.getWorld();
    for (int i = 0; i < points; i++) {
      double angle = (2.0 * Math.PI * i) / points;
      double x = base.getX() + Math.cos(angle) * radius;
      double z = base.getZ() + Math.sin(angle) * radius;
      world.spawnParticle(particle, x, base.getY(), z, 1, 0.0, 0.0, 0.0, 0.0);
    }
  }
}
