package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.snapshot.StoredBelongings;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.qol.app.QolStore;
import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * The Travel Compass: a durable entitlement to free biome trips. The player keeps exactly one copy
 * anywhere in their own inventory, may put it away by dropping it, and gets it back with {@code
 * /travelcompass}. Reconciling never moves or replaces an ordinary item.
 */
final class StarterCompass {
  static final String NAME = QolCopy.compassItemName();
  static final String STOWED = QolCopy.compassItemStowed(TravelCompassCommand.NAME);
  private static final NamespacedKey OWNER = new NamespacedKey("thestorm", "starter_rtp_owner");
  private static final int STORAGE = 36;
  private static final int HOTBAR = 9;

  /** The last hotbar slot, where the compass has always started. */
  static final int PREFERRED_SLOT = 8;

  private final Map<UUID, Integer> charges = new HashMap<>();
  private final Map<UUID, Integer> holds = new HashMap<>();

  /** Players whose profile has loaded this session; before that the balance is unknown. */
  private final Set<UUID> known = new HashSet<>();

  /** Players who put the compass away. It keeps its trips but stays out of their inventory. */
  private final Set<UUID> stowed = new HashSet<>();

  private final ModuleContext context;
  private final QolStore store;
  private final SealedWorlds sealed;

  StarterCompass(ModuleContext context, QolStore store, SealedWorlds sealed) {
    this.context = context;
    this.store = store;
    this.sealed = sealed;
  }

  void loaded(Player player, int remaining, boolean putAway) {
    var id = player.getUniqueId();
    known.add(id);
    if (remaining > 0) charges.put(id, remaining);
    else charges.remove(id);
    if (putAway) stowed.add(id);
    else stowed.remove(id);
    reconcile(player);
  }

  /** The player has trips left, whether or not the compass is put away. */
  boolean pending(Player player) {
    return manages(player) && remaining(player) > 0;
  }

  /** The compass belongs in the player's inventory: trips are left and it is not put away. */
  boolean carried(Player player) {
    return pending(player) && !stowed.contains(player.getUniqueId());
  }

  boolean stowed(Player player) {
    return stowed.contains(player.getUniqueId());
  }

  boolean loaded(Player player) {
    return known.contains(player.getUniqueId());
  }

  int remaining(Player player) {
    return charges.getOrDefault(player.getUniqueId(), 0);
  }

  boolean manages(Player player) {
    return !sealed.isSealed(player.getWorld())
        && context
            .services()
            .find(ArenaPresence.class)
            .map(arena -> arena.arenaOf(player.getUniqueId()).isEmpty())
            .orElse(true)
        && context
            .services()
            .find(StoredBelongings.class)
            .filter(stored -> stored.of(player.getUniqueId()))
            .isEmpty();
  }

  static boolean marked(@Nullable ItemStack item) {
    return item != null
        && item.hasItemMeta()
        && item.getItemMeta().getPersistentDataContainer().has(OWNER, PersistentDataType.STRING);
  }

  private static boolean owned(Player player, @Nullable ItemStack item) {
    if (item == null || !marked(item)) return false;
    var owner =
        item.getItemMeta().getPersistentDataContainer().get(OWNER, PersistentDataType.STRING);
    return player.getUniqueId().toString().equals(owner);
  }

  static ItemStack item(Player player, int remaining) {
    var item = new ItemStack(Material.COMPASS);
    item.editMeta(meta -> {
      meta.displayName(Component.text(NAME));
      meta.lore(
          List.of(
              Component.text(QolCopy.compassItemLoreUse()),
              Component.text(
                  remaining == 1
                      ? QolCopy.compassItemLoreSingle(remaining)
                      : QolCopy.compassItemLoreMany(remaining)),
              Component.text(QolCopy.compassItemLoreDrop(TravelCompassCommand.NAME))));
      // Two copies must never merge into one stack that reconciling would keep as one item.
      meta.setMaxStackSize(1);
      meta.getPersistentDataContainer()
          .set(OWNER, PersistentDataType.STRING, player.getUniqueId().toString());
    });
    return item;
  }

  /**
   * Keeps exactly one up-to-date compass where the player put it. Extra copies, copies outside the
   * player's own storage and a compass that is put away or out of trips are removed. A missing
   * compass goes into the last hotbar slot when it is free, else the right-most empty hotbar slot,
   * else the first empty inventory slot, so it never lands in the hand a new player starts with.
   */
  void reconcile(Player player) {
    if (!manages(player)) return;
    var inventory = player.getInventory();
    var left = remaining(player);
    var keep = left > 0 && !stowed.contains(player.getUniqueId());
    var cursor = player.getItemOnCursor();
    var held = keep && owned(player, cursor);
    if (marked(cursor) && !held) player.setItemOnCursor(null);
    var kept = sweep(player, keep && !held);
    if (!keep || held) return;
    if (kept != -1) {
      var current = item(player, left);
      if (!current.equals(inventory.getItem(kept))) inventory.setItem(kept, current);
      return;
    }
    var empty = emptySlot(inventory);
    if (empty == -1) {
      context
          .hud()
          .actionBars()
          .show(
              player,
              Source.INVENTORY,
              Component.text(QolCopy.compassActionBarInventoryFull(NAME)));
      return;
    }
    inventory.setItem(empty, item(player, left));
  }

  /**
   * Removes every compass copy except, when {@code keepOne}, the first one the player owns in their
   * storage. Returns that kept slot, or -1.
   */
  private static int sweep(Player player, boolean keepOne) {
    var inventory = player.getInventory();
    var kept = -1;
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      var at = inventory.getItem(slot);
      if (!marked(at)) continue;
      if (keepOne && kept == -1 && slot < STORAGE && owned(player, at)) kept = slot;
      else inventory.setItem(slot, null);
    }
    return kept;
  }

  /**
   * The right-most empty hotbar slot, starting from {@link #PREFERRED_SLOT}, else the first empty
   * inventory slot, else -1. Holding the compass turns clicks into the biome picker, so it stays
   * out of the first hotbar slot whenever there is room elsewhere.
   */
  private static int emptySlot(PlayerInventory inventory) {
    for (var slot = PREFERRED_SLOT; slot >= 0; slot--) {
      if (empty(inventory, slot)) return slot;
    }
    for (var slot = HOTBAR; slot < STORAGE; slot++) {
      if (empty(inventory, slot)) return slot;
    }
    return -1;
  }

  private static boolean empty(PlayerInventory inventory, int slot) {
    var existing = inventory.getItem(slot);
    return existing == null || existing.isEmpty();
  }

  /**
   * Reserves one trip before travel starts. A replayed dialog callback cannot pass this once the
   * balance is exhausted, including while an earlier trip is still in flight.
   */
  boolean hold(Player player) {
    var id = player.getUniqueId();
    var left = charges.getOrDefault(id, 0);
    if (left <= 0) return false;
    var remaining = left - 1;
    if (remaining > 0) charges.put(id, remaining);
    else charges.remove(id);
    holds.merge(id, 1, Integer::sum);
    reconcile(player);
    return true;
  }

  /** Gives back a reservation when the trip does not arrive. */
  void refund(Player player) {
    var id = player.getUniqueId();
    var held = holds.getOrDefault(id, 0);
    if (held <= 0) return;
    if (held == 1) holds.remove(id);
    else holds.put(id, held - 1);
    if (!player.isOnline()) return;
    charges.merge(id, 1, Integer::sum);
    reconcile(player);
  }

  void arrived(Player player) {
    var id = player.getUniqueId();
    var held = holds.getOrDefault(id, 0);
    var consumed = held > 0;
    if (consumed) {
      if (held == 1) holds.remove(id);
      else holds.put(id, held - 1);
    } else if (!pending(player)) return;
    var arrival = new Arrival(player, id, consumed);
    var _ =
        store
            .spendStarterCharge(id)
            .whenCompleteAsync(
                (left, failure) -> finishArrival(arrival, left, failure),
                context.scheduler().mainThread());
  }

  private record Arrival(Player player, UUID id, boolean consumed) {}

  private void finishArrival(Arrival arrival, @Nullable Integer left, @Nullable Throwable failure) {
    var player = arrival.player();
    if (failure != null) {
      context.logger().error("Could not spend a compass trip for {}", arrival.id(), failure);
      if (arrival.consumed() && player.isOnline()) {
        charges.merge(arrival.id(), 1, Integer::sum);
        reconcile(player);
      }
      return;
    }
    if (!arrival.consumed()) {
      var remaining = left == null ? 0 : left;
      if (remaining > 0) charges.put(arrival.id(), remaining);
      else charges.remove(arrival.id());
    }
    if (player.isOnline()) reconcile(player);
  }

  /**
   * Puts the compass away: every copy leaves the inventory, the trips stay, and the choice is saved
   * so reconnecting does not bring it back. A cancelled drop can hand the item back after this
   * event, so a second pass runs on the next tick.
   */
  void stow(Player player) {
    var first = !stowed(player);
    logSave(player.getUniqueId(), setStowed(player, true));
    context
        .scheduler()
        .runOnMainThread(() -> {
          if (player.isOnline()) reconcile(player);
        });
    if (!first) return;
    Say.info(player, Say.STORM, STOWED);
  }

  /** {@code /travelcompass}: takes the compass back out. */
  void restore(Player player) {
    var id = player.getUniqueId();
    if (!manages(player)) {
      Say.error(player, Say.STORM, QolCopy.compassRestoreWrongWorld(NAME));
      return;
    }
    if (!known.contains(id)) {
      Say.error(player, Say.STORM, QolCopy.compassRestoreLoading(NAME));
      return;
    }
    if (remaining(player) <= 0) {
      Say.info(player, Say.STORM, QolCopy.compassRestoreEmpty(NAME));
      return;
    }
    logSave(id, setStowed(player, false));
    if (Arrays.stream(player.getInventory().getStorageContents()).anyMatch(StarterCompass::marked)
        || marked(player.getItemOnCursor())) {
      Say.success(player, Say.STORM, QolCopy.compassRestoreInInventory(NAME));
    } else {
      Say.error(player, Say.STORM, QolCopy.compassRestoreInventoryFull(NAME));
    }
  }

  /** Applies the same choice from the item, command, or settings and returns its durable write. */
  CompletableFuture<Void> setStowed(Player player, boolean putAway) {
    var id = player.getUniqueId();
    var changed = putAway ? stowed.add(id) : stowed.remove(id);
    reconcile(player);
    return changed
        ? store.setStarterCompassStowed(id, putAway)
        : CompletableFuture.completedFuture(null);
  }

  private void logSave(UUID id, CompletableFuture<Void> saved) {
    var _ =
        saved.whenComplete((ignored, failure) -> {
          if (failure != null) {
            context.logger().error("Could not save whether {} put the compass away", id, failure);
          }
        });
  }

  void left(Player player) {
    var id = player.getUniqueId();
    charges.remove(id);
    holds.remove(id);
    known.remove(id);
    stowed.remove(id);
  }

  void afterRespawn(Player player) {
    context
        .scheduler()
        .runOnMainThread(() -> {
          if (player.isOnline()) reconcile(player);
        });
  }
}
