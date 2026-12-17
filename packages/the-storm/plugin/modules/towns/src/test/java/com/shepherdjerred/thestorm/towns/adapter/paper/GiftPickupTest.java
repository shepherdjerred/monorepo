package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.NpcGiftDrops;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.event.player.PlayerAttemptPickupItemEvent;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;

final class GiftPickupTest extends AegisServer {

  @Test
  void aSpawnVisitorCanCollectTheGiftReservedForThem() {
    var item = world.dropItem(new Location(world, 0.5, Y, 0.5), ItemStack.of(Material.BREAD));
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, item, 0)).isCancelled()).isTrue();

    NpcGiftDrops.reserve(item, bob.getUniqueId());
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, item, 0)).isCancelled()).isFalse();
  }

  @Test
  void aGiftKeptForSomeoneElseStaysTheirsOnAnOpenClaim() {
    var item = world.dropItem(new Location(world, CLAIM_X, Y, Z), ItemStack.of(Material.BREAD));
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, item, 0)).isCancelled()).isFalse();

    NpcGiftDrops.reserve(item, alice.getUniqueId());
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, item, 0)).isCancelled()).isTrue();

    NpcGiftDrops.reserve(item, bob.getUniqueId());
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, item, 0)).isCancelled()).isFalse();
  }

  @Test
  void anOutsiderCanCollectOnlyTheirOwnGiftOnAPrivateClaim() throws InterruptedException {
    alice.teleport(new Location(world, CLAIM_X, Y, Z));
    assertThat(server.dispatchCommand(alice, "claim flag private-pickup true")).isTrue();
    awaitLine(alice, "private-pickup is now on here.");
    var item = world.dropItem(new Location(world, CLAIM_X, Y, Z), ItemStack.of(Material.BREAD));
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, item, 0)).isCancelled()).isTrue();

    item.setOwner(bob.getUniqueId());
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, item, 0)).isCancelled()).isTrue();

    NpcGiftDrops.reserve(item, alice.getUniqueId());
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, item, 0)).isCancelled()).isTrue();

    NpcGiftDrops.reserve(item, bob.getUniqueId());
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, item, 0)).isCancelled()).isFalse();

    var cancelled = new PlayerAttemptPickupItemEvent(bob, item, 0);
    cancelled.setCancelled(true);
    assertThat(call(cancelled).isCancelled()).isTrue();
  }
}
