package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.store.RewardStore;
import com.shepherdjerred.thestorm.arena.domain.game.Notice;
import com.shepherdjerred.thestorm.arena.domain.game.NoticeKind;
import com.shepherdjerred.thestorm.core.snapshot.DeliveryProof;
import com.shepherdjerred.thestorm.core.snapshot.ItemData;
import com.shepherdjerred.thestorm.core.snapshot.PlayerSessions;
import com.shepherdjerred.thestorm.core.snapshot.RestoreMarker;
import com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotBook;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotKeeper;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotStore;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Predicate;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/**
 * Every arena's snapshots, and the vault loot waiting for players outside. Main thread only.
 *
 * <p>The snapshot lifecycle itself is core's {@link SnapshotKeeper} over the arena's own table and
 * marker key; this adds the arena's notices and hands out vault loot whenever a player stands
 * outside with their belongings back.
 */
final class Snapshots {

  private final PaperContext runtime;
  private final SnapshotKeeper keeper;
  private final RewardStore rewards;
  private final Texts texts;
  private final VaultReceipt vaultReceipt;
  private final DeliveryProof proof;
  private final SealedWorlds sealed;
  private final Set<UUID> delivering = new HashSet<>();
  private final Set<UUID> settlingRewards = new HashSet<>();

  /**
   * What the snapshots are kept with.
   *
   * @param store stored snapshots
   * @param rewards waiting vault loot
   * @param texts messages
   * @param saved the server's saved player data, to confirm restores without a new login
   */
  record Parts(
      SnapshotStore store,
      RewardStore rewards,
      Texts texts,
      SavedPlayerData saved,
      SealedWorlds sealed,
      DeliveryProof proof) {}

  Snapshots(PaperContext runtime, Parts parts) {
    this.runtime = runtime;
    this.keeper =
        new SnapshotKeeper(
            new SnapshotKeeper.Parts(
                runtime.plugin(),
                runtime.scheduler(),
                runtime.time(),
                parts.store(),
                new RestoreMarker(runtime.plugin(), "arena_restored_snapshot"),
                parts.saved()),
            parts.sealed().sessions(),
            PlayerSessions.Mode.ARENA,
            runtime::spellPending);
    this.rewards = parts.rewards();
    this.texts = parts.texts();
    this.vaultReceipt = new VaultReceipt(runtime.plugin());
    this.sealed = parts.sealed();
    this.proof = parts.proof();
    sealed.sessions().onReturn(this::returned);
  }

  private void returned(UUID id) {
    var player = runtime.server().getPlayer(id);
    if (player != null && player.isOnline()) deliver(player);
  }

  /**
   * A reward stays pending while the player is offline, dead, in an arena, or in a sealed world.
   */
  static boolean withholdsReward(
      boolean online, boolean dead, boolean inArena, boolean worldSealed) {
    return !online || dead || inArena || worldSealed;
  }

  /** Offline, dead, and in-arena checks run before the sealed-world lookup. */
  private boolean withheld(Player player) {
    var online = player.isOnline();
    var dead = online && player.isDead();
    var inArena = online && !dead && runtime.inArena(player.getUniqueId());
    var worldSealed = online && !dead && !inArena && sealed.isSealed(player.getWorld());
    return withholdsReward(online, dead, inArena, worldSealed)
        || sealed.sessions().occupied(player.getUniqueId())
        || player.getGameMode() != org.bukkit.GameMode.SURVIVAL;
  }

  /**
   * Reads back the snapshots a crash left behind, then restores every online player who has one and
   * is not in an arena.
   */
  void load(Predicate<UUID> inArena) {
    keeper.load(() -> {
      for (var player : runtime.server().getOnlinePlayers()) {
        if (!inArena.test(player.getUniqueId())) {
          recover(player, keeper.joinedFromDisk(player.getUniqueId()));
        }
      }
    });
  }

  /** Why a new snapshot of {@code player} cannot be taken yet, if it cannot. */
  Optional<SnapshotBook.Refusal> refusal(UUID player) {
    return keeper.refusal(player);
  }

  /**
   * Runs {@code then} once {@code player}'s last restore is confirmed or stalls; it rechecks the
   * refusal itself.
   */
  void whenClean(UUID player, Runnable then) {
    keeper.whenClean(player, then);
  }

  /** Saves the survival snapshot before emptying the inventory for the arena. */
  void capture(Player player, String arena, Consumer<Boolean> done) {
    keeper.capture(player, arena, done);
  }

  void captureFrozen(Player player, String arena, Consumer<Optional<ItemData>> done) {
    keeper.captureFrozen(player, arena, done);
  }

  /**
   * A snapshot finished storing after its player left the arena. It remains in the database until a
   * later login proves that the restored player data reached disk.
   */
  void forget(UUID player) {
    runtime.logger().debug("Keeping snapshot of {} until player data confirms restore", player);
  }

  /**
   * Restores {@code player}'s snapshot if they have one, and hands out vault loot waiting for them.
   * Returns false if there was nothing to restore. A dead player is restored once they respawn.
   */
  boolean restore(Player player) {
    var outcome = keeper.restore(player);
    if (outcome == SnapshotKeeper.Outcome.RESTORED) {
      deliver(player);
    }
    return outcome != SnapshotKeeper.Outcome.NOTHING;
  }

  /** Whether {@code player} is being put back right now: their restore teleport is allowed. */
  boolean restoring(UUID player) {
    return keeper.restoring(player);
  }

  /**
   * On join: restores a snapshot left by a crash (after respawning, if dead), and hands out loot.
   */
  void recover(Player player) {
    recover(player, true);
  }

  /** Rechecks a player already online, without treating the in-memory marker as disk proof. */
  void recoverWhileOnline(Player player) {
    recover(player, false);
  }

  private void recover(Player player, boolean loadedFromDisk) {
    if (loadedFromDisk) {
      settleRewards(player);
    }
    switch (keeper.recover(player, loadedFromDisk)) {
      case RESTORED -> {
        deliver(player);
        texts.notice(player, Notice.of(NoticeKind.RESTORED));
      }
      case PROOF_PENDING, NOTHING -> deliver(player);
      case AWAITING_RESPAWN -> {
        // Restored once they respawn.
      }
    }
  }

  /** A fresh login or verified save proves both the inventory and receipt reached disk. */
  private void settleRewards(Player player) {
    var ids = vaultReceipt.ids(player);
    if (ids.isEmpty() || !settlingRewards.add(player.getUniqueId())) {
      return;
    }
    var _ =
        rewards
            .acknowledge(player.getUniqueId(), ids)
            .whenCompleteAsync(
                (ignored, failure) -> {
                  settlingRewards.remove(player.getUniqueId());
                  if (failure != null) {
                    runtime.logger().error("Could not acknowledge saved vault loot", failure);
                    return;
                  }
                  if (player.isOnline()) {
                    vaultReceipt.clear(player, ids);
                    deliver(player);
                  }
                },
                runtime.mainThread());
  }

  /** The player respawned: restore them if their restore waited for it. */
  void respawned(Player player) {
    if (keeper.respawned(player.getUniqueId())) {
      recoverWhileOnline(player);
    }
  }

  /** Whether {@code player}'s restore waits for them to respawn. */
  boolean waitsForRespawn(UUID player) {
    return keeper.waitsForRespawn(player);
  }

  /**
   * Hands {@code player} whole reward rows that fit. The rows stay durable until player data proves
   * the matching inventory receipt.
   */
  void deliver(Player player) {
    var id = player.getUniqueId();
    if (!proof.available()) return;
    if (keeper.refusal(id).equals(Optional.of(SnapshotBook.Refusal.CLEANUP_PENDING))) {
      // Do not replace a queued admission callback while the restore proof is pending.
      runtime
          .scheduler()
          .runOnMainThreadLater(
              java.time.Duration.ofMillis(250),
              () -> {
                if (player.isOnline()) deliver(player);
              });
      return;
    }
    if (settlingRewards.contains(id) || !delivering.add(id)) {
      return;
    }
    var revision = sealed.sessions().revision(id);
    var _ =
        rewards
            .pending(id)
            .whenCompleteAsync(
                (pending, failure) -> {
                  delivering.remove(id);
                  if (failure != null) {
                    runtime.logger().error("Could not read waiting vault loot", failure);
                  } else if (sealed.sessions().revision(id) != revision || !player.isOnline()) {
                    returned(id);
                  } else {
                    runtime.guarded(
                        "handing out vault loot to " + player.getName(),
                        () -> handOut(player, pending));
                  }
                },
                runtime.mainThread());
  }

  private void handOut(Player player, List<RewardStore.PendingReward> pending) {
    if (pending.isEmpty()) {
      return;
    }
    if (withheld(player)) {
      return;
    }
    var recorded = vaultReceipt.ids(player);
    var delivered = false;
    for (var reward : pending) {
      if (recorded.contains(reward.id())) {
        continue;
      }
      var items =
          Arrays.stream(ItemStack.deserializeItemsFromBytes(reward.items().bytes()))
              .filter(item -> !item.isEmpty())
              .toArray(ItemStack[]::new);
      var before =
          Arrays.stream(player.getInventory().getStorageContents())
              .map(item -> item == null ? null : item.clone())
              .toArray(ItemStack[]::new);
      var leftovers = player.getInventory().addItem(items);
      if (!leftovers.isEmpty()) {
        player.getInventory().setStorageContents(before);
        continue;
      }
      try {
        vaultReceipt.record(player, reward.id());
      } catch (RuntimeException failure) {
        player.getInventory().setStorageContents(before);
        throw failure;
      }
      delivered = true;
    }
    if (delivered || !recorded.isEmpty()) verifyVault(player);
  }

  private void verifyVault(Player player) {
    var id = player.getUniqueId();
    var key = new org.bukkit.NamespacedKey(runtime.plugin(), "arena_vault_delivery");
    var value = vaultReceipt.ids(player).toString();
    player
        .getPersistentDataContainer()
        .set(key, org.bukkit.persistence.PersistentDataType.STRING, value);
    settlingRewards.add(id);
    var _ =
        proof
            .save(player, key, value)
            .whenCompleteAsync(
                (ignored, failure) -> {
                  settlingRewards.remove(id);
                  if (failure != null) {
                    runtime.logger().error("Could not verify saved vault loot for {}", id, failure);
                  } else if (player.isOnline()) {
                    settleRewards(player);
                    texts.notice(player, Notice.of(NoticeKind.VAULT_DELIVERED));
                  }
                  if (!player.isOnline()) returned(id);
                },
                runtime.mainThread());
  }

  /** Whether {@code player} has a snapshot waiting to be restored. */
  boolean holds(UUID player) {
    return keeper.holds(player);
  }
}
