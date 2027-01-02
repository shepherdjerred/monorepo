package com.shepherdjerred.thestorm.creative.adapter.paper;

import com.shepherdjerred.thestorm.core.snapshot.ItemData;
import com.shepherdjerred.thestorm.core.snapshot.PlayerStates;
import com.shepherdjerred.thestorm.creative.app.VisitBody;
import com.shepherdjerred.thestorm.creative.domain.BodyRole;
import com.shepherdjerred.thestorm.creative.domain.CreativeCopy;
import com.shepherdjerred.thestorm.creative.domain.PlotGrid;
import java.time.Instant;
import java.util.Arrays;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

/** Captures and applies a visit body, including the ender chest the shared snapshot omits. */
public final class CreativeBodies {

  private CreativeBodies() {}

  /** Check for a veto before restoring any survival items. */
  static boolean survivalMode(Player player, VisitBody survival) {
    var mode = GameMode.valueOf(survival.snapshot().vitals().gameMode());
    if (player.getGameMode() != mode) player.setGameMode(mode);
    if (player.getGameMode() == mode) return true;
    CreativeVisitMessages.error(player, CreativeCopy.sessionRefusalRestoreFirst());
    return false;
  }

  /** Feet on the glowstone crossing at the recovered spawn. */
  public static Location spawn(World world) {
    return new Location(world, PlotGrid.SPAWN_X + 0.5, PlotGrid.SPAWN_Y, PlotGrid.SPAWN_Z + 0.5);
  }

  /** {@code player} right now, including the ender chest. The cursor must already be settled. */
  public static VisitBody capture(Player player, BodyRole role, Instant now) {
    return new VisitBody(
        role,
        PlayerStates.capture(player, role.wire(), now),
        ItemData.of(ItemStack.serializeItemsAsBytes(contents(player.getEnderChest()))));
  }

  /** No unrelated inventory change may disappear across the asynchronous save. */
  static boolean unchanged(Player player, VisitBody original) {
    var current = capture(player, BodyRole.SURVIVAL, original.snapshot().takenAt());
    // A World Gate captures inside PlayerMoveEvent. Paper still commits that step after
    // the freeze begins. Keep the original landing, accepting only that local movement.
    var before = original.snapshot().position();
    var after = current.snapshot().position();
    return before.world().equals(after.world())
        && Math.abs(before.x() - after.x()) < 1
        && Math.abs(before.y() - after.y()) < 1
        && Math.abs(before.z() - after.z()) < 1
        && current.snapshot().inventory().equals(original.snapshot().inventory())
        && current.snapshot().experience().equals(original.snapshot().experience())
        && current.enderChest().equals(original.enderChest())
        && player.getItemOnCursor().isEmpty();
  }

  /** Restore ender storage only after a verified landing. */
  public static boolean apply(Player player, VisitBody body, Server server) {
    if (!player.getUniqueId().equals(body.snapshot().player())) {
      throw new IllegalArgumentException("Cannot restore another player's creative visit");
    }
    PlayerStates.discardHeld(player);
    if (!PlayerStates.apply(player, body.snapshot(), server)) return false;
    var ender = player.getEnderChest();
    ender.clear();
    ender.setContents(ItemStack.deserializeItemsFromBytes(body.enderChest().bytes()));
    return true;
  }

  /** Empties the player into a fresh creative visit: no items, no ender chest, creative flight. */
  public static void openFresh(Player player) {
    PlayerStates.wipe(player, GameMode.CREATIVE);
    player.getEnderChest().clear();
    if (player.getGameMode() != GameMode.CREATIVE) return;
    player.setAllowFlight(true);
    player.setFlying(true);
    player.setFlySpeed(0.1f);
  }

  private static ItemStack[] contents(Inventory inventory) {
    return Arrays.stream(inventory.getContents())
        .map(item -> item == null ? ItemStack.empty() : item)
        .toArray(ItemStack[]::new);
  }
}
