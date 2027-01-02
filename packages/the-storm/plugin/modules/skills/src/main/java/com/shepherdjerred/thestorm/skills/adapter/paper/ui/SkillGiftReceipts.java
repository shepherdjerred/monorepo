package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.skills.app.MilestoneClaimStore;
import com.shepherdjerred.thestorm.skills.domain.MilestoneClaim;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.function.Predicate;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

/** Item delivery receipts saved alongside the player's inventory. */
final class SkillGiftReceipts {
  private final ModuleContext context;
  private final NamespacedKey key;
  private final NamespacedKey last;
  private final com.shepherdjerred.thestorm.core.snapshot.DeliveryProof proof;

  SkillGiftReceipts(ModuleContext context) {
    this.context = context;
    this.proof = com.shepherdjerred.thestorm.core.snapshot.DeliveryProof.paced(context);
    this.last = new NamespacedKey(context.plugin(), "last_skill_gift");
    this.key = new NamespacedKey(context.plugin(), "skill_gift_receipts");
  }

  boolean available() {
    return proof.available();
  }

  Predicate<MilestoneClaim> unclaimed(Player player) {
    var receipts = Set.copyOf(ids(player));
    return claim -> !claim.isClaimed() && !receipts.contains(id(claim));
  }

  void record(Player player, MilestoneClaim claim) {
    var receipts = new ArrayList<>(ids(player));
    receipts.add(id(claim));
    write(player, receipts);
    player.getPersistentDataContainer().set(last, PersistentDataType.STRING, id(claim));
    var playerId = player.getUniqueId();
    var _ =
        proof
            .save(player, last, id(claim))
            .whenComplete((ignored, failure) -> {
              if (failure != null) {
                context
                    .logger()
                    .warn("Awaiting login proof for skill gift to {}", playerId, failure);
              }
            });
  }

  /** Only loaded player data can prove an earlier handoff survived a save. */
  void joined(Player player, MilestoneClaimStore store) {
    var confirmed = Set.copyOf(ids(player));
    if (confirmed.isEmpty()) return;
    var playerId = player.getUniqueId();
    var _ =
        store
            .list(playerId)
            .thenCompose(claims ->
                CompletableFuture.allOf(
                    claims.stream()
                        .filter(claim -> !claim.isClaimed() && confirmed.contains(id(claim)))
                        .map(claim -> store.markClaimed(playerId, claim.milestoneKey()))
                        .toArray(CompletableFuture<?>[]::new)))
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) {
                    context
                        .logger()
                        .error("Could not acknowledge saved skill gifts for {}", playerId, failure);
                  } else if (player.isOnline()) {
                    write(
                        player,
                        ids(player).stream()
                            .filter(receipt -> !confirmed.contains(receipt))
                            .toList());
                  }
                },
                context.scheduler().mainThread());
  }

  private List<String> ids(Player player) {
    return player
        .getPersistentDataContainer()
        .getOrDefault(key, PersistentDataType.LIST.strings(), List.of());
  }

  private void write(Player player, List<String> receipts) {
    var data = player.getPersistentDataContainer();
    if (receipts.isEmpty()) {
      data.remove(key);
    } else {
      data.set(key, PersistentDataType.LIST.strings(), receipts);
    }
  }

  private static String id(MilestoneClaim claim) {
    return claim.milestoneKey() + "@" + claim.awardedAt();
  }
}
