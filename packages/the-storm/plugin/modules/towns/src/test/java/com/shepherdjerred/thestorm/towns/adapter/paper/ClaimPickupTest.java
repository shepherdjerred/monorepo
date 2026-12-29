package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Item;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.ItemMergeEvent;
import org.bukkit.event.inventory.InventoryPickupItemEvent;
import org.bukkit.event.player.PlayerAttemptPickupItemEvent;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Items dropped on Aegis are anyone's to pick up until Alice turns on private pickup; then only her
 * town and the players she trusts may, and Bob is told whose items they are. Someone else's death
 * drop stays protected either way.
 */
final class ClaimPickupTest extends AegisServer {

  private Item dropOnClaim() {
    return world.dropItem(new Location(world, CLAIM_X + 2, Y, Z), ItemStack.of(Material.BREAD));
  }

  private boolean pickedUp(PlayerMock player, Item item) {
    return !call(new PlayerAttemptPickupItemEvent(player, item, 0)).isCancelled();
  }

  private void privatePickup() throws InterruptedException {
    alice.teleport(new Location(world, CLAIM_X + 2, Y, Z));
    assertThat(server.dispatchCommand(alice, "claim flag private-pickup true")).isTrue();
    awaitLine(alice, "private-pickup is now on here.");
  }

  @Test
  void anyoneMayPickUpWhatIsDroppedOnAClaimByDefault() {
    var item = dropOnClaim();

    assertThat(pickedUp(bob, item)).isTrue();
    assertThat(pickedUp(alice, item)).isTrue();
  }

  @Test
  void privatePickupKeepsItemsForTheTownAndTellsOthersWhose() throws InterruptedException {
    privatePickup();
    var item = dropOnClaim();

    assertThat(pickedUp(bob, item)).isFalse();
    awaitLine(bob, "Alice keeps dropped items on this claim private.");
    assertThat(pickedUp(alice, item)).isTrue();
    assertThat(plugin.denials.totals())
        .containsEntry(
            new ProtectionDenials.Key(
                ProtectionDenials.Act.PICKUP,
                ProtectionDenials.Reason.PRIVATE_PICKUP,
                ProtectionDenials.Land.TOWN),
            1L);
  }

  @Test
  void privatePickupTellsAVisitorOnceAWhileNotEveryTick() throws InterruptedException {
    privatePickup();
    var item = dropOnClaim();
    assertThat(pickedUp(bob, item)).isFalse();
    awaitLine(bob, "keeps dropped items");

    for (var tick = 0; tick < 20; tick++) {
      assertThat(pickedUp(bob, item)).isFalse();
      server.getScheduler().performOneTick();
    }

    assertThat(bob.nextComponentMessage()).isNull();
    assertThat(plugin.denials.totals())
        .as("21 refused attempts on one item spot inside the pickup window count once")
        .containsExactly(
            java.util.Map.entry(
                new ProtectionDenials.Key(
                    ProtectionDenials.Act.PICKUP,
                    ProtectionDenials.Reason.PRIVATE_PICKUP,
                    ProtectionDenials.Land.TOWN),
                1L));
  }

  @Test
  void aPlayerTrustedOnThePrivateClaimMayPickUp() throws InterruptedException {
    privatePickup();
    assertThat(server.dispatchCommand(alice, "claim trust Bob")).isTrue();
    awaitLine(alice, "Bob may now build");

    assertThat(pickedUp(bob, dropOnClaim())).isTrue();
  }

  @Test
  void someoneElsesDeathDropStaysProtectedOnAnOpenClaim() {
    var drops = new Drops(new NamespacedKey(plugin, "death_drop"));
    var item = dropOnClaim();
    drops.markDeath(item, alice.getUniqueId());

    assertThat(pickedUp(bob, item)).isFalse();
    assertThat(pickedUp(bob, item)).isFalse();
    assertThat(pickedUp(alice, item)).isTrue();
    assertThat(plugin.denials.totals())
        .as("a quiet refusal counts by the claim rule that kept the drop, once per spot")
        .containsExactly(
            java.util.Map.entry(
                new ProtectionDenials.Key(
                    ProtectionDenials.Act.PICKUP,
                    ProtectionDenials.Reason.CLAIM,
                    ProtectionDenials.Land.TOWN),
                1L));

    var wild = world.dropItem(new Location(world, WILD_X, Y, Z), ItemStack.of(Material.BREAD));
    drops.markDeath(wild, alice.getUniqueId());
    assertThat(pickedUp(bob, wild)).isTrue();
  }

  /**
   * A mob nobody controls takes what anyone may pick up. Refusals fall back to where the mob came
   * from, which MockBukkit cannot report ({@code getOrigin}); {@code PickupTest} covers which items
   * stay closed ({@code ProtectionEngine.opensPickup}).
   */
  @Test
  void aWildMobMayPickUpWhatAnyoneMayOnAClaim() {
    var zombie = world.spawn(new Location(world, WILD_X, Y, Z), Zombie.class);

    assertThat(takes(zombie, dropOnClaim())).isTrue();
  }

  @Test
  void hoppersCannotLoadAcrossOwnersOrTakeDeathDrops() {
    var bread = dropOnClaim();
    var local = container(CLAIM_X);
    assertThat(call(new InventoryPickupItemEvent(local, bread)).isCancelled()).isFalse();
    assertThat(call(new InventoryPickupItemEvent(container(WILD_X), bread)).isCancelled()).isTrue();
    new Drops(new NamespacedKey(plugin, "death_drop")).markDeath(bread, bob.getUniqueId());
    assertThat(call(new InventoryPickupItemEvent(local, bread)).isCancelled()).isTrue();
    assertThat(call(new ItemMergeEvent(bread, dropOnClaim())).isCancelled()).isTrue();
    assertThat(pickedUp(alice, bread)).isFalse();
    assertThat(pickedUp(bob, bread)).isTrue();
  }

  private boolean takes(Zombie zombie, Item item) {
    return !call(new EntityPickupItemEvent(zombie, item, 0)).isCancelled();
  }
}
