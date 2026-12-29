package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Act;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Land;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials.Reason;
import java.lang.reflect.Proxy;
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
import org.jspecify.annotations.Nullable;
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

  private Inventory inventoryAt(int x, int y, @Nullable Object holder) {
    var location = new Location(world, x, y, Z);
    return (Inventory)
        Proxy.newProxyInstance(
            Inventory.class.getClassLoader(),
            new Class<?>[] {Inventory.class},
            (proxy, method, args) ->
                switch (method.getName()) {
                  case "getLocation" -> location.clone();
                  case "getHolder" -> holder;
                  default -> throw new UnsupportedOperationException(method.getName());
                });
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
    assertThat(moved(inventoryAt(hopper.getX(), Y, null), inventoryAt(target.getX(), Y - 1, null)))
        .isTrue();
    assertThat(moved(inventoryAt(target.getX(), Y - 1, null), inventoryAt(hopper.getX(), Y, null)))
        .isTrue();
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

    var hopperEnd = inventoryAt(hopper.getX(), Y, null);
    var composterEnd = inventoryAt(bobsComposter.getX(), Y - 1, null);
    var chestEnd = inventoryAt(chest.getX(), Y, null);
    var bobsCartEnd = inventoryAt(CLAIM_X + 6, Y + 1, bobsCart);
    assertThat(moved(hopperEnd, composterEnd)).isTrue();
    assertThat(moved(chestEnd, inventoryAt(bobsHopper.getX(), Y - 1, null))).isTrue();
    assertThat(moved(bobsCartEnd, chestEnd)).isTrue();

    // Townmate Bob's cart also receives from Alice's town-shared lock, while outsider Carol's
    // composter and cart against Alice's wilderness shared hopper are refused.
    var wildHopper = place(alice, 130, Y, Material.HOPPER);
    var bobsWildCart = placeCart(bob, 131, Y + 1);
    var carolsComposter = place(carol, 130, Y - 1, Material.COMPOSTER);
    var carolsCart = placeCart(carol, 130, Y + 1);
    assertThat(
            moved(inventoryAt(wildHopper.getX(), Y, null), inventoryAt(131, Y + 1, bobsWildCart)))
        .isTrue();
    assertThat(
            moved(
                inventoryAt(wildHopper.getX(), Y, null),
                inventoryAt(carolsComposter.getX(), Y - 1, null)))
        .isFalse();
    assertThat(moved(inventoryAt(wildHopper.getX(), Y, null), inventoryAt(130, Y + 1, carolsCart)))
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
  void preExistingUnplacedComposterWorksOnOwnClaimAndCampButNotWildernessOrPublicBuild()
      throws InterruptedException {
    // 1. Town claim: pre-existing unplaced composter matches town-shared AND private lock on claim.
    var townHopper = place(alice, CLAIM_X + 4, Y, Material.HOPPER);
    block(CLAIM_X + 4, Y - 1, Z).setType(Material.COMPOSTER);
    assertThat(moved(inventoryAt(CLAIM_X + 4, Y, null), inventoryAt(CLAIM_X + 4, Y - 1, null)))
        .isTrue();

    lockListener()
        .service()
        .shareWithTown(alice.getUniqueId(), LockGuard.position(townHopper), false);
    tick();
    assertThat(moved(inventoryAt(CLAIM_X + 4, Y, null), inventoryAt(CLAIM_X + 4, Y - 1, null)))
        .isTrue();

    // 2. PUBLIC_BUILD turns off pre-existing unplaced composter allowance.
    alice.teleport(new Location(world, CLAIM_X + 4, Y, Z));
    assertThat(server.dispatchCommand(alice, "claim flag public-build true")).isTrue();
    awaitLine(alice, "public-build is now on here.");
    assertThat(moved(inventoryAt(CLAIM_X + 4, Y, null), inventoryAt(CLAIM_X + 4, Y - 1, null)))
        .isFalse();
    assertThat(server.dispatchCommand(alice, "claim flag public-build false")).isTrue();
    awaitLine(alice, "public-build is now off here.");

    // 3. Camp claim: Bob creates a camp, claims chunk (20, 10), places hopper over composter.
    assertThat(server.dispatchCommand(bob, "camp create")).isTrue();
    awaitLine(bob, "Created your camp.");
    var campX = 20 * 16 + 4;
    bob.teleport(new Location(world, campX, Y, Z));
    assertThat(server.dispatchCommand(bob, "claim")).isTrue();
    awaitLine(bob, "Claimed chunk 20, 10 for Bob.");
    place(bob, campX, Y, Material.HOPPER);
    block(campX, Y - 1, Z).setType(Material.COMPOSTER);
    assertThat(moved(inventoryAt(campX, Y, null), inventoryAt(campX, Y - 1, null))).isTrue();

    // 4. Wilderness: pre-existing unplaced composter is still refused (NO_PLACER).
    place(alice, 134, Y, Material.HOPPER);
    block(134, Y - 1, Z).setType(Material.COMPOSTER);
    assertThat(moved(inventoryAt(134, Y, null), inventoryAt(134, Y - 1, null))).isFalse();
  }

  @Test
  void unplacedLockableAndForeignOrPersonalClaimComposterAreStillRefusedAndCounted()
      throws InterruptedException {
    // 1. Unplaced lockable container (chest) on Aegis's claim is still refused (NO_PLACER).
    place(alice, CLAIM_X + 5, Y, Material.HOPPER);
    block(CLAIM_X + 5, Y - 1, Z).setType(Material.CHEST);
    for (var tick = 0; tick < 5; tick++) {
      assertThat(moved(inventoryAt(CLAIM_X + 5, Y, null), inventoryAt(CLAIM_X + 5, Y - 1, null)))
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
    assertThat(moved(inventoryAt(CLAIM_X + 7, Y, null), inventoryAt(CLAIM_X + 7, Y - 1, null)))
        .isFalse();

    // 3. Townmate cannot drain another member's personal chunk unplaced composter across border.
    joinAegis(bob);
    bob.teleport(new Location(world, CLAIM_X + 16, Y, Z));
    assertThat(server.dispatchCommand(bob, "claim personal")).isTrue();
    awaitLine(bob, "Chunk 11, 10 is yours.");
    place(alice, CLAIM_X + 15, Y, Material.HOPPER);
    block(CLAIM_X + 16, Y, Z).setType(Material.COMPOSTER);
    assertThat(moved(inventoryAt(CLAIM_X + 15, Y, null), inventoryAt(CLAIM_X + 16, Y, null)))
        .isFalse();

    assertThat(plugin.denials.totals())
        .containsEntry(
            new ProtectionDenials.Key(Act.ITEM_TRANSFER, Reason.NO_PLACER, Land.NONE), 3L);
    assertThat(counterValues(DenialCounts.LOCK_TRANSFER_METRIC))
        .containsEntry(List.of("no_placer", "hopper", "chest"), 1L)
        .containsEntry(List.of("no_placer", "hopper", "composter"), 2L);
  }
}
