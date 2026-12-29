package com.shepherdjerred.thestorm.towns.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.ui.menu.MenuHolder;
import org.bukkit.Location;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class TownSettingsMenusTest extends AegisServer {

  @Test
  void aClaimClickChangesTheSameProtectionAsTheCommand() throws InterruptedException {
    var onClaim = block(CLAIM_X, Y, Z);
    alice.teleport(new Location(world, CLAIM_X, Y, Z));
    assertThat(breakAllowed(bob, onClaim)).isFalse();

    run(alice, "claim settings");
    assertThat(alice.getOpenInventory().getTopInventory().getHolder())
        .isInstanceOf(MenuHolder.class);
    click(alice, "Public building and containers: Off");
    awaitLine(alice, "public-build is now on here");
    assertThat(breakAllowed(bob, onClaim)).isTrue();

    run(alice, "claim flag public-build false");
    awaitLine(alice, "public-build is now off here");
    assertThat(breakAllowed(bob, onClaim)).isFalse();
  }

  @Test
  void aMemberCannotUseReadOnlyFlagsAndAnOwnerCannotUseAStaleClaimMenu()
      throws InterruptedException {
    run(alice, "town invite Bob");
    awaitLine(bob, "Alice invited you to Aegis.");
    run(bob, "town accept Aegis");
    awaitLine(bob, "You joined Aegis.");
    awaitLine(alice, "Bob joined the town.");
    bob.teleport(new Location(world, CLAIM_X, Y, Z));
    run(bob, "claim settings");
    click(bob, "Public building and containers: Off");

    alice.teleport(new Location(world, CLAIM_X, Y, Z));
    run(alice, "claim settings");
    click(alice, "Public building and containers: Off");
    // Move between the click event and its scheduled action while the old menu stays open.
    alice.setLocation(new Location(world, 180, Y, Z));
    awaitLine(alice, "Stand in the same claim to change its settings.");

    var outsider = server.addPlayer("Outsider");
    assertThat(breakAllowed(outsider, block(CLAIM_X, Y, Z))).isFalse();
    assertThat(breakAllowed(outsider, block(180, Y, Z))).isFalse();
  }

  @Test
  void revokingAnOutsiderInTheMenuRemovesTheirClaimAccess() throws InterruptedException {
    alice.teleport(new Location(world, CLAIM_X, Y, Z));
    run(alice, "claim trust Bob");
    awaitLine(alice, "Bob may now build");
    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isTrue();

    run(alice, "claim settings");
    click(alice, "Trusted players");
    server.getScheduler().performTicks(2);
    click(alice, "Bob");
    awaitLine(alice, "Bob is no longer trusted on this chunk.");
    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isFalse();
  }

  @Test
  void theTownDashboardUsesTheTownWideFriendCommandAndExistingLockMenu()
      throws InterruptedException {
    run(alice, "town settings");
    click(alice, "Town-wide friend access");
    awaitLine(alice, "2 shared chunks");
    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isFalse();
    run(alice, "town access confirm");
    awaitLine(alice, "Updated 2 shared chunks.");
    for (var x : new int[] {CLAIM_X, 180}) {
      alice.teleport(new Location(world, x, Y, Z));
      run(alice, "claim info");
      awaitLine(alice, "Friends of the owner may build and open containers here.");
    }

    run(alice, "town settings");
    click(alice, "Lock settings");
    server.getScheduler().performOneTick();
    assertThat(alice.getOpenInventory().getTopInventory().getHolder())
        .isInstanceOf(LockSettingsMenu.class);
  }

  private void run(PlayerMock player, String command) {
    assertThat(server.dispatchCommand(player, command)).isTrue();
  }

  private void click(PlayerMock player, String label) {
    var view = player.getOpenInventory();
    var top = view.getTopInventory();
    for (var slot = 0; slot < top.getSize(); slot++) {
      var item = top.getItem(slot);
      if (item != null
          && item.hasItemMeta()
          && plain(requireNonNull(item.getItemMeta().displayName())).equals(label)) {
        var event =
            call(
                new InventoryClickEvent(
                    view,
                    InventoryType.SlotType.CONTAINER,
                    slot,
                    ClickType.LEFT,
                    InventoryAction.PICKUP_ALL));
        assertThat(event.isCancelled()).isTrue();
        return;
      }
    }
    org.assertj.core.api.Assertions.fail("Could not find menu item %s", label);
  }
}
