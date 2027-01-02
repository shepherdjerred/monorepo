package com.shepherdjerred.thestorm.war.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.war.domain.Side;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** A player in a war, and everything they get back when it ends. */
final class Recruit {

  private static final int FULL_FOOD = 20;

  private final Player player;
  private final @Nullable Side side;
  private final Location home;
  private final GameMode mode;
  private final @Nullable ItemStack @Nullable [] belongings;
  private double respawnIn;

  /**
   * @param side the side they fight on, or null for a spectator
   */
  Recruit(Player player, @Nullable Side side) {
    this.player = player;
    this.side = side;
    this.home = requireNonNull(player.getLocation());
    this.mode = player.getGameMode();
    this.belongings = player.getInventory().getContents();
  }

  Player player() {
    return player;
  }

  @Nullable Side side() {
    return side;
  }

  boolean down() {
    return respawnIn > 0;
  }

  void fall(double seconds) {
    respawnIn = seconds;
    player.setGameMode(GameMode.SPECTATOR);
  }

  /** Counts the wait down; true on the step it ends. */
  boolean waited(double seconds) {
    if (!down()) return false;
    respawnIn -= seconds;
    return !down();
  }

  void fight(Location at) {
    player.teleport(at);
    player.setGameMode(GameMode.SURVIVAL);
    heal();
  }

  private void heal() {
    player.clearActivePotionEffects();
    player.setFireTicks(0);
    player.setFallDistance(0);
    player.setHealth(20);
    player.setFoodLevel(FULL_FOOD);
    player.setSaturation(FULL_FOOD);
  }

  void goHome() {
    respawnIn = 0;
    player.getInventory().setContents(requireNonNull(belongings));
    heal();
    player.teleport(home);
    player.setGameMode(mode);
  }
}
