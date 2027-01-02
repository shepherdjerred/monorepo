package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.snapshot.DeliveryProof;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.essentials.app.store.KitClaimStore;
import com.shepherdjerred.thestorm.essentials.app.store.KitClaimStore.PendingKit;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import java.time.Duration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.bukkit.NamespacedKey;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;

/** Delivers durable kit claims to an online player, one at a time on the main thread. */
final class KitDeliveries {

  private static final Duration ACK_RETRY = Duration.ofSeconds(5);

  private final PaperRuntime runtime;
  private final KitClaimStore claims;
  private final KitItems items;
  private final Plugin plugin;
  private final SealedWorlds sealed;
  private final Set<UUID> delivering = new HashSet<>();
  private final Set<UUID> rerun = new HashSet<>();
  private final Map<UUID, Long> revisions = new HashMap<>();
  private final DeliveryProof proof;

  /**
   * What a delivery needs.
   *
   * @param runtime server and scheduler
   * @param claims pending kit claims
   * @param items the kit contents
   * @param plugin the owning plugin, for delivery markers
   * @param sealed worlds that must not receive kit items
   */
  record Parts(
      PaperRuntime runtime,
      KitClaimStore claims,
      KitItems items,
      Plugin plugin,
      SealedWorlds sealed,
      DeliveryProof proof) {}

  KitDeliveries(Parts parts) {
    this.runtime = parts.runtime();
    this.claims = parts.claims();
    this.items = parts.items();
    this.plugin = parts.plugin();
    this.sealed = parts.sealed();
    this.proof = parts.proof();
    sealed.sessions().onReturn(this::deliver);
  }

  /** A kit stays pending while the player is in a sealed world. */
  static boolean withholds(boolean worldSealed) {
    return worldSealed;
  }

  /** Forget only volatile delivery guards. The player's inventory and marker save together. */
  void quit(UUID player) {
    revisions.remove(player);
  }

  /** Checks what is owed now or on the next join if the player has disconnected. Main thread. */
  void deliver(UUID player) {
    if (!delivering.add(player)) {
      rerun.add(player);
      return;
    }
    if (runtime.server().getPlayer(player) == null || !proof.available()) {
      finished(player);
      return;
    }
    revisions.put(player, sealed.sessions().revision(player));
    runtime.onMain(
        claims.pending(player),
        "loading pending kits",
        pending -> next(player, pending, 0),
        failure -> finished(player));
  }

  private void next(UUID player, List<PendingKit> pending, int index) {
    if (index >= pending.size()) {
      finished(player);
      return;
    }
    var online = runtime.server().getPlayer(player);
    if (online == null) {
      finished(player);
      return;
    }
    if (online.isDead()
        || online.getGameMode() != org.bukkit.GameMode.SURVIVAL
        || revisions.getOrDefault(player, -1L) != sealed.sessions().revision(player)
        || withholds(sealed.isSealed(online.getWorld()))
        || sealed.sessions().occupied(player)) {
      finished(player);
      return;
    }
    var kit = pending.get(index);
    var marker = new NamespacedKey(plugin, "kit_delivery_" + kit.name());
    var persistedAt = online.getPersistentDataContainer().get(marker, PersistentDataType.LONG);
    if (persistedAt != null && persistedAt >= kit.claimedAt().toEpochMilli()) {
      acknowledge(player, pending, index);
      return;
    }
    try {
      if (!items.give(online, kit.name())) {
        Say.error(online, Say.STORM, EssentialsCopy.kitInventoryFull());
        finished(player);
        return;
      }
    } catch (RuntimeException failure) {
      runtime.report("delivering kit " + kit.name() + " to " + player, failure);
      finished(player);
      return;
    }
    online
        .getPersistentDataContainer()
        .set(marker, PersistentDataType.LONG, kit.claimedAt().toEpochMilli());
    var receipt = new NamespacedKey(plugin, "kit_delivery_receipt");
    var token = kit.name() + "/" + kit.claimedAt().toEpochMilli();
    online.getPersistentDataContainer().set(receipt, PersistentDataType.STRING, token);
    runtime.onMain(
        proof.save(online, receipt, token),
        "confirming kit " + kit.name(),
        ignored -> acknowledge(player, pending, index),
        failure -> finished(player));
  }

  private void acknowledge(UUID player, List<PendingKit> pending, int index) {
    var kit = pending.get(index);
    runtime.onMain(
        claims.acknowledge(player, kit),
        "acknowledging kit " + kit.name(),
        ignored -> next(player, pending, index + 1),
        failure -> {
          var _ =
              runtime
                  .scheduler()
                  .runOnMainThreadLater(ACK_RETRY, () -> acknowledge(player, pending, index));
        });
  }

  private void finished(UUID player) {
    revisions.remove(player);
    delivering.remove(player);
    if (rerun.remove(player)) {
      deliver(player);
    }
  }
}
