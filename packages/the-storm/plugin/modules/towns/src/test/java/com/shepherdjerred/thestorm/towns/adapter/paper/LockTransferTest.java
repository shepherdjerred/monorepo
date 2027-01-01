package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Act;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Land;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Reason;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.minecart.HopperMinecart;
import org.bukkit.event.Event;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityPlaceEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Paper integration tests for non-lockable transfer containers, townmate unlocked transfer ends,
 * pre-existing claim non-lockables, and lock transfer Prometheus metrics.
 */
final class LockTransferTest extends AegisServer {

  /** The four non-lockable containers that still track placers for hopper transfers. */
  enum NonLockable {
    COMPOSTER,
    JUKEBOX,
    CHISELED_BOOKSHELF,
    DECORATED_POT
  }

  private Placers placers() {
    return new Placers(new NamespacedKey(plugin, "placed_by"));
  }

  private LockListener lockListener() {
    for (var registered : PlayerInteractEvent.getHandlerList().getRegisteredListeners()) {
      if (registered.getListener() instanceof LockListener listener) {
        return listener;
      }
    }
    throw new IllegalStateException("lock listener is not registered");
  }

  private Block place(PlayerMock player, int x, int y, Material type) {
    var target = block(x, y, Z);
    target.setType(type);
    var event =
        new BlockPlaceEvent(
            target,
            target.getState(),
            target.getRelative(BlockFace.DOWN),
            new ItemStack(type),
            player,
            true,
            EquipmentSlot.HAND);
    assertThat(call(event).isCancelled()).isFalse();
    tick();
    return target;
  }

  private boolean moved(Inventory from, Inventory to) {
    return !call(new InventoryMoveItemEvent(from, new ItemStack(Material.DIAMOND), to, true))
        .isCancelled();
  }

  private HopperMinecart placeCart(PlayerMock player, int x, int y) {
    var rail = block(x, y, Z);
    rail.setType(Material.RAIL);
    var cart = world.spawn(rail.getLocation(), HopperMinecart.class);
    call(new EntityPlaceEvent(cart, player, rail, BlockFace.UP, EquipmentSlot.HAND));
    return cart;
  }

  private void joinAegis(PlayerMock player) throws InterruptedException {
    assertThat(server.dispatchCommand(alice, "town invite " + player.getName())).isTrue();
    awaitLine(player, "Alice invited you to Aegis.");
    assertThat(server.dispatchCommand(player, "town accept Aegis")).isTrue();
    awaitLine(player, "You joined Aegis.");
  }

  @ParameterizedTest
  @EnumSource(NonLockable.class)
  void placingNonLockableTransferContainerTracksPlacerWithoutLockingAndAllowsTransfer(
      NonLockable kind) {
    var type = Material.valueOf(kind.name());
    var hopper = place(alice, 120, Y, Material.HOPPER);
    var target = place(alice, 120, Y - 1, type);

    assertThat(placers().placedBy(target)).isEqualTo(alice.getUniqueId());
    assertThat(lockListener().locks().lockOf(target)).isNull();
    var interact =
        new PlayerInteractEvent(
            bob, Action.RIGHT_CLICK_BLOCK, null, target, BlockFace.UP, EquipmentSlot.HAND);
    assertThat(call(interact).useInteractedBlock()).isNotEqualTo(Event.Result.DENY);
    assertThat(moved(container(hopper.getX(), Y, null), container(target.getX(), Y - 1, null)))
        .isTrue();
    assertThat(moved(container(target.getX(), Y - 1, null), container(hopper.getX(), Y, null)))
        .isTrue();
  }

  @Test
  void dropTransferLeavesOnlyTheRemainderAndRemovesAnEmptiedDrop() {
    var inventory = server.createInventory(null, 9);
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      inventory.setItem(slot, new ItemStack(Material.STONE, 64));
    }
    inventory.setItem(0, new ItemStack(Material.DIAMOND, 62));
    var drop = world.dropItem(alice.getLocation(), new ItemStack(Material.DIAMOND, 5));
    assertThat(LockHeld.transfer(drop, inventory)).isFalse();
    assertThat(drop.getItemStack().getAmount()).isEqualTo(3);
    assertThat(inventory.getItem(0)).isEqualTo(new ItemStack(Material.DIAMOND, 64));

    inventory.clear(1);
    assertThat(LockHeld.transfer(drop, inventory)).isTrue();
    assertThat(drop.isDead()).isTrue();
    assertThat(inventory.getItem(1)).isEqualTo(new ItemStack(Material.DIAMOND, 3));
  }

  @ParameterizedTest
  @EnumSource(NonLockable.class)
  void breakingNonLockableTransferContainerForgetsItsPlacer(NonLockable kind) {
    var type = Material.valueOf(kind.name());
    var target = place(alice, 124, Y, type);
    assertThat(placers().placedBy(target)).isEqualTo(alice.getUniqueId());

    call(new BlockBreakEvent(target, alice));

    assertThat(placers().placedBy(target)).isNull();
  }

  @Test
  void townmateUnlockedComposterHopperAndCartFeedTownSharedLockWhileOutsiderIsRefused()
      throws InterruptedException {
    var carol = server.addPlayer("Carol");
    plugin.know(carol.getUniqueId(), "Carol");
    joinAegis(bob);

    // Alice's town-shared locked hopper and chest on Aegis claim.
    var hopper = place(alice, CLAIM_X + 4, Y, Material.HOPPER);
    var chest = place(alice, CLAIM_X + 6, Y, Material.CHEST);

    // Bob puts down a composter, an unlocked hopper (nolock), and a hopper minecart.
    var bobsComposter = place(bob, CLAIM_X + 4, Y - 1, Material.COMPOSTER);
    assertThat(server.dispatchCommand(bob, "lock mode nolock")).isTrue();
    awaitLine(bob, "nolock is on");
    var bobsHopper = place(bob, CLAIM_X + 6, Y - 1, Material.HOPPER);
    var bobsCart = placeCart(bob, CLAIM_X + 6, Y + 1);

    var hopperEnd = container(hopper.getX(), Y, null);
    var composterEnd = container(bobsComposter.getX(), Y - 1, null);
    var chestEnd = container(chest.getX(), Y, null);
    var bobsCartEnd = container(CLAIM_X + 6, Y + 1, bobsCart);
    assertThat(moved(hopperEnd, composterEnd)).isTrue();
    assertThat(moved(chestEnd, container(bobsHopper.getX(), Y - 1, null))).isTrue();
    assertThat(moved(bobsCartEnd, chestEnd)).isTrue();

    // Townmate Bob's cart also receives from Alice's town-shared lock, while outsider Carol's
    // composter and cart against Alice's wilderness shared hopper are refused.
    var wildHopper = place(alice, 130, Y, Material.HOPPER);
    var bobsWildCart = placeCart(bob, 131, Y + 1);
    var carolsComposter = place(carol, 130, Y - 1, Material.COMPOSTER);
    var carolsCart = placeCart(carol, 130, Y + 1);
    assertThat(moved(container(wildHopper.getX(), Y, null), container(131, Y + 1, bobsWildCart)))
        .isTrue();
    assertThat(
            moved(
                container(wildHopper.getX(), Y, null),
                container(carolsComposter.getX(), Y - 1, null)))
        .isFalse();
    assertThat(moved(container(wildHopper.getX(), Y, null), container(130, Y + 1, carolsCart)))
        .isFalse();
    assertThat(counterValues(DenialCounts.LOCK_TRANSFER_METRIC))
        .containsEntry(List.of("other_placer", "hopper", "composter"), 1L)
        .containsEntry(List.of("other_placer", "hopper", "hopper_minecart"), 1L);

    // Turning town share off stops even townmate Bob's composter.
    lockListener().service().shareWithTown(alice.getUniqueId(), LockGuard.position(hopper), false);
    tick();
    assertThat(moved(hopperEnd, composterEnd)).isFalse();
  }

  @Test
  void joiningANewTownDoesNotRebindExistingHopperAccess() throws InterruptedException {
    joinAegis(bob);
    var carol = server.addPlayer("Carol");
    plugin.know(carol.getUniqueId(), "Carol");
    carol.addAttachment(plugin, Track.GOVERNOR.permission(1), true);
    assertThat(server.dispatchCommand(carol, "town create Birch")).isTrue();
    awaitLine(carol, "Founded Birch");
    var hopper = place(bob, 130, Y, Material.HOPPER);
    var source = container(hopper.getX(), Y, null);
    var oldTown = container(129, Y, placeCart(alice, 129, Y));
    var newTown = container(131, Y, placeCart(carol, 131, Y));
    assertThat(moved(source, oldTown)).isTrue();
    assertThat(moved(source, newTown)).isFalse();
    assertThat(server.dispatchCommand(bob, "town leave")).isTrue();
    awaitLine(bob, "You left Aegis.");
    assertThat(server.dispatchCommand(carol, "town invite Bob")).isTrue();
    awaitLine(bob, "Carol invited you to Birch.");
    assertThat(server.dispatchCommand(bob, "town accept Birch")).isTrue();
    awaitLine(bob, "You joined Birch.");
    assertThat(moved(source, oldTown)).isFalse();
    assertThat(moved(source, newTown)).isFalse();
  }

  @Test
  void preExistingUnplacedComposterWorksOnOwnClaimAndCampButNotWildernessOrPublicBuild()
      throws InterruptedException {
    // 1. Town claim: pre-existing unplaced composter matches town-shared AND private lock on claim.
    var townHopper = place(alice, CLAIM_X + 4, Y, Material.HOPPER);
    block(CLAIM_X + 4, Y - 1, Z).setType(Material.COMPOSTER);
    assertThat(moved(container(CLAIM_X + 4, Y, null), container(CLAIM_X + 4, Y - 1, null)))
        .isTrue();

    lockListener()
        .service()
        .shareWithTown(alice.getUniqueId(), LockGuard.position(townHopper), false);
    tick();
    assertThat(moved(container(CLAIM_X + 4, Y, null), container(CLAIM_X + 4, Y - 1, null)))
        .isTrue();

    // 2. PUBLIC_BUILD turns off pre-existing unplaced composter allowance.
    alice.teleport(new Location(world, CLAIM_X + 4, Y, Z));
    assertThat(server.dispatchCommand(alice, "claim flag public-build true")).isTrue();
    awaitLine(alice, "public-build is now on here.");
    assertThat(moved(container(CLAIM_X + 4, Y, null), container(CLAIM_X + 4, Y - 1, null)))
        .isFalse();
    assertThat(server.dispatchCommand(alice, "claim flag public-build false")).isTrue();
    awaitLine(alice, "public-build is now off here.");

    // 3. Camp claim: Bob creates a camp, claims chunk (40, 10), places hopper over composter.
    assertThat(server.dispatchCommand(bob, "camp create")).isTrue();
    awaitLine(bob, "Created your camp.");
    var campX = 40 * 16 + 4;
    bob.teleport(new Location(world, campX, Y, Z));
    assertThat(server.dispatchCommand(bob, "claim")).isTrue();
    awaitLine(bob, "Claimed chunk 40, 10 for Bob.");
    place(bob, campX, Y, Material.HOPPER);
    block(campX, Y - 1, Z).setType(Material.COMPOSTER);
    assertThat(moved(container(campX, Y, null), container(campX, Y - 1, null))).isTrue();

    // 4. Wilderness: pre-existing unplaced composter is still refused (NO_PLACER).
    place(alice, 134, Y, Material.HOPPER);
    block(134, Y - 1, Z).setType(Material.COMPOSTER);
    assertThat(moved(container(134, Y, null), container(134, Y - 1, null))).isFalse();
  }

  @Test
  void unplacedLockableAndForeignOrPersonalClaimComposterAreStillRefusedAndCounted()
      throws InterruptedException {
    // 1. Unplaced lockable container (chest) on Aegis's claim is still refused (NO_PLACER).
    place(alice, CLAIM_X + 5, Y, Material.HOPPER);
    block(CLAIM_X + 5, Y - 1, Z).setType(Material.CHEST);
    for (var tick = 0; tick < 5; tick++) {
      assertThat(moved(container(CLAIM_X + 5, Y, null), container(CLAIM_X + 5, Y - 1, null)))
          .isFalse();
    }

    // 2. Foreign lock owner on Aegis's claim cannot use Aegis's unplaced composter.
    var carol = server.addPlayer("Carol");
    plugin.know(carol.getUniqueId(), "Carol");
    alice.teleport(new Location(world, CLAIM_X + 7, Y, Z));
    assertThat(server.dispatchCommand(alice, "claim trust Carol")).isTrue();
    awaitLine(alice, "Carol may now build");
    place(carol, CLAIM_X + 7, Y, Material.HOPPER);
    block(CLAIM_X + 7, Y - 1, Z).setType(Material.COMPOSTER);
    assertThat(moved(container(CLAIM_X + 7, Y, null), container(CLAIM_X + 7, Y - 1, null)))
        .isFalse();

    // 3. Alice's existing hopper cannot drain the composter once the home belongs to Bob.
    joinAegis(bob);
    place(alice, CLAIM_X + 17, Y, Material.HOPPER);
    bob.teleport(new Location(world, CLAIM_X + 16, Y, Z));
    assertThat(server.dispatchCommand(bob, "claim personal")).isTrue();
    awaitLine(bob, "Chunk 11, 10 is yours.");
    block(CLAIM_X + 16, Y, Z).setType(Material.COMPOSTER);
    assertThat(moved(container(CLAIM_X + 17, Y, null), container(CLAIM_X + 16, Y, null))).isFalse();

    // 4. Across the home boundary the border guard stops the transfer before lock checks.
    place(alice, CLAIM_X + 15, Y, Material.HOPPER);
    assertThat(moved(container(CLAIM_X + 15, Y, null), container(CLAIM_X + 16, Y, null))).isFalse();

    assertThat(plugin.denials.totals())
        .containsEntry(new ProtectionDenials.Key(Act.ITEM_TRANSFER, Reason.BORDER, Land.TOWN), 1L)
        .containsEntry(
            new ProtectionDenials.Key(Act.ITEM_TRANSFER, Reason.NO_PLACER, Land.NONE), 3L);
    assertThat(counterValues(DenialCounts.LOCK_TRANSFER_METRIC))
        .containsEntry(List.of("no_placer", "hopper", "chest"), 1L)
        .containsEntry(List.of("no_placer", "hopper", "composter"), 2L);
  }
}
