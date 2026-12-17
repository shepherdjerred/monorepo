package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.player.PlayerAttemptPickupItemEvent;
import org.bukkit.inventory.Inventory;
import org.jspecify.annotations.Nullable;

/**
 * Counts refused item pickups and container transfers, which the server retries every tick and no
 * player is told about. Each refused pickup of one item by one player, and each refused route
 * between two containers, counts once per window ({@link #nextWindow()}), so a stuck hopper or a
 * player standing on a protected drop is one refusal, not thousands. The rule behind it is not
 * known here, so the reason is {@code cancelled}. Main thread only.
 */
public final class RefusalObserver implements Listener {

  /** Bounds the remembered refusals between windows. */
  private static final int MAX_REMEMBERED = 4096;

  private record Pickup(UUID player, UUID item) {}

  private final ProtectionDenials denials;
  private final Set<Pickup> pickups = new HashSet<>();
  private final Set<List<Integer>> transfers = new HashSet<>();

  public RefusalObserver(ProtectionDenials denials) {
    this.denials = denials;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onPickup(PlayerAttemptPickupItemEvent event) {
    if (!event.isCancelled() || !Humans.isHuman(event.getPlayer())) {
      return;
    }
    var key = new Pickup(event.getPlayer().getUniqueId(), event.getItem().getUniqueId());
    if (pickups.size() < MAX_REMEMBERED && pickups.add(key)) {
      denials.record(
          ProtectionDenials.Act.PICKUP,
          ProtectionDenials.Reason.CANCELLED,
          ProtectionDenials.Land.UNKNOWN);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onTransfer(InventoryMoveItemEvent event) {
    if (!event.isCancelled()) {
      return;
    }
    var key = route(event.getSource(), event.getDestination());
    if (transfers.size() < MAX_REMEMBERED && transfers.add(key)) {
      denials.record(
          ProtectionDenials.Act.ITEM_TRANSFER,
          ProtectionDenials.Reason.CANCELLED,
          ProtectionDenials.Land.UNKNOWN);
    }
  }

  /** Starts a new window: the next refusal of each pickup or route counts again. */
  public void nextWindow() {
    pickups.clear();
    transfers.clear();
  }

  private static List<Integer> route(Inventory source, Inventory destination) {
    var from = source.getLocation();
    var to = destination.getLocation();
    return List.of(
        worldHash(from),
        blockX(from),
        blockY(from),
        blockZ(from),
        worldHash(to),
        blockX(to),
        blockY(to),
        blockZ(to));
  }

  private static int worldHash(@Nullable Location at) {
    return at == null || at.getWorld() == null ? 0 : at.getWorld().getUID().hashCode();
  }

  private static int blockX(@Nullable Location at) {
    return at == null ? 0 : at.getBlockX();
  }

  private static int blockY(@Nullable Location at) {
    return at == null ? 0 : at.getBlockY();
  }

  private static int blockZ(@Nullable Location at) {
    return at == null ? 0 : at.getBlockZ();
  }
}
