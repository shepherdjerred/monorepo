package com.shepherdjerred.thestorm.towns.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.Recap;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.event.Event;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * {@code /lock settings}, the chest menu, per-kind auto-lock switches, friend access on locks, and
 * the one-time placement tip. Alice places in the wilderness; Bob is a stranger and, in some tests,
 * her friend.
 */
final class LockSettingsTest extends AegisServer {

  private static final int ROW = 40;

  private record Inbox(List<Recap.LockUpdate> updates) implements Recap {
    @Override
    public void lock(LockUpdate update) {
      updates.add(update);
    }

    @Override
    public void friendship(UUID actor, UUID other, boolean request) {
      throw new AssertionError();
    }

    @Override
    public void town(TownUpdate update) {
      throw new AssertionError();
    }
  }

  private Recap.LockUpdate receipt(String action, int count) {
    return new Recap.LockUpdate(
        alice.getUniqueId(),
        bob.getUniqueId(),
        action,
        new Recap.LockBatch(count, Optional.empty()));
  }

  /** Friendships by player: Alice's only friend is Bob. */
  private final Set<UUID> aliceFriends = new java.util.HashSet<>();

  private final Friends friends =
      new Friends() {
        @Override
        public boolean areFriends(UUID a, UUID b) {
          return friendsOf(a).contains(b) && friendsOf(b).contains(a);
        }

        @Override
        public Set<UUID> friendsOf(UUID player) {
          return player.equals(alice.getUniqueId())
              ? Set.copyOf(aliceFriends)
              : Set.of(alice.getUniqueId());
        }

        @Override
        public boolean autoAcceptsTeleportFrom(UUID target, UUID requester) {
          return false;
        }

        @Override
        public Optional<String> knownName(UUID player) {
          return Optional.empty();
        }
      };

  private Block next() {
    var block = block(ROW + nextX++, Y, Z);
    block.setType(Material.AIR);
    return block;
  }

  private int nextX;

  private boolean place(PlayerMock player, Block block, Material type) {
    block.setType(type);
    var event =
        new BlockPlaceEvent(
            block,
            block.getState(),
            block.getRelative(BlockFace.DOWN),
            new ItemStack(type),
            player,
            true,
            EquipmentSlot.HAND);
    var allowed = !call(event).isCancelled();
    tick();
    return allowed;
  }

  private Event.Result rightClick(PlayerMock player, Block block) {
    return call(new PlayerInteractEvent(
            player, Action.RIGHT_CLICK_BLOCK, null, block, BlockFace.UP, EquipmentSlot.HAND))
        .useInteractedBlock();
  }

  private void settings(String line) {
    assertThat(server.dispatchCommand(alice, "lock settings " + line)).isTrue();
    tick();
  }

  @Test
  void returningAHomeToSharedLandDoesNotActivateANewTownGrant() throws InterruptedException {
    server.dispatchCommand(alice, "town invite Bob");
    awaitLine(bob, "Alice invited you to Aegis.");
    server.dispatchCommand(bob, "town accept Aegis");
    awaitLine(bob, "You joined Aegis.");
    server.dispatchCommand(alice, "claim personal");
    awaitLine(alice, "Chunk 11, 10 is yours.");
    var chest = block(179, Y, Z);
    assertThat(place(alice, chest, Material.BARREL)).isTrue();
    assertThat(rightClick(bob, chest)).isEqualTo(Event.Result.DENY);
    server.dispatchCommand(alice, "claim shared");
    awaitLine(alice, "Chunk 11, 10 is shared");
    assertThat(rightClick(bob, chest)).isEqualTo(Event.Result.DENY);
  }

  @Test
  void delegatedCommandsCannotTurnOffPlacementOrOpenAReview() {
    messages(alice);
    com.shepherdjerred.thestorm.core.players.DelegatedCommand.run(() -> {
      server.dispatchCommand(alice, "lock settings autolock off");
      server.dispatchCommand(alice, "lock all trust Bob here");
      server.dispatchCommand(alice, "lock apply 1");
    });
    tick();
    assertThat(messages(alice))
        .noneMatch(line -> line.contains("will change") || line.contains("Saved changes"));
    var locked = next();
    assertThat(place(alice, locked, Material.BARREL)).isTrue();
    assertThat(rightClick(bob, locked)).isEqualTo(Event.Result.DENY);
  }

  private String label(PlayerMock player, int slot) {
    var item = requireNonNull(player.getOpenInventory().getTopInventory().getItem(slot));
    return plain(requireNonNull(item.getItemMeta().displayName()));
  }

  private List<String> infoLore() {
    var info = requireNonNull(alice.getOpenInventory().getTopInventory().getItem(4));
    return requireNonNull(info.getItemMeta().lore()).stream().map(AegisServer::plain).toList();
  }

  private void click(PlayerMock player, int slot) {
    var event =
        new InventoryClickEvent(
            player.getOpenInventory(),
            slot < 27 ? InventoryType.SlotType.CONTAINER : InventoryType.SlotType.QUICKBAR,
            slot,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    call(event);
    assertThat(event.isCancelled()).isTrue();
    tick();
  }

  @Test
  void theMenuOpensWithEverySwitchOnAndAClickTurnsOneOffAndBackOn() {
    assertThat(server.dispatchCommand(alice, "lock settings")).isTrue();

    var top = alice.getOpenInventory().getTopInventory();
    assertThat(top.getSize()).isEqualTo(27);
    assertThat(label(alice, 10)).isEqualTo("Auto-lock: On");
    assertThat(label(alice, 11)).isEqualTo("Containers: On");
    assertThat(label(alice, 12)).isEqualTo("Doors and gates: On");
    assertThat(label(alice, 13)).isEqualTo("Frames and stands: On");
    assertThat(label(alice, 14)).isEqualTo("Town access: On");
    assertThat(label(alice, 15)).isEqualTo("Friend access: On");
    assertThat(label(alice, 20)).isEqualTo("Persist: Off");
    assertThat(label(alice, 22)).isEqualTo("Quiet: Off");
    assertThat(label(alice, 24)).isEqualTo("Drop transfer: Off");

    click(alice, 12);
    assertThat(label(alice, 12)).isEqualTo("Doors and gates: Off");
    assertThat(label(alice, 11)).isEqualTo("Containers: On");
    click(alice, 12);
    assertThat(label(alice, 12)).isEqualTo("Doors and gates: On");
  }

  @Test
  void clicksOutsideTheSwitchesAndInThePlayersOwnInventoryChangeNothing() {
    assertThat(server.dispatchCommand(alice, "lock settings")).isTrue();

    click(alice, 0);
    click(alice, 4);
    click(alice, 40);

    for (var slot : new int[] {10, 11, 12, 13, 14, 15}) {
      assertThat(label(alice, slot)).endsWith("On");
    }
    assertThat(alice.getOpenInventory().getTopInventory().getItem(0)).isNull();
  }

  @Test
  void theInfoItemShowsTheFriendCountAndPointsToFriend() {
    aliceFriends.add(bob.getUniqueId());
    plugin.services.provide(Friends.class, friends);

    assertThat(server.dispatchCommand(alice, "lock settings")).isTrue();

    assertThat(infoLore()).contains("You have 1 friend", "Manage them with /friend");
  }

  @Test
  void theInfoItemSaysWhenTheFriendsModuleIsOff() {
    assertThat(server.dispatchCommand(alice, "lock settings")).isTrue();

    assertThat(infoLore()).contains("Friends are not available right now");
  }

  @Test
  void aSwitchTurnedOffInTheMenuSkipsLockingThatKind() {
    assertThat(server.dispatchCommand(alice, "lock settings")).isTrue();
    click(alice, 12);
    alice.closeInventory();
    var door = next();
    var barrel = next();

    assertThat(place(alice, door, Material.OAK_DOOR)).isTrue();
    assertThat(place(alice, barrel, Material.BARREL)).isTrue();

    assertThat(rightClick(bob, door)).isNotEqualTo(Event.Result.DENY);
    assertThat(rightClick(bob, barrel)).isEqualTo(Event.Result.DENY);
  }

  @Test
  void theCommandsTurnEachKindOffAndOn() {
    var containers = next();
    var doors = next();
    var gate = next();

    settings("containers off");
    assertThat(messages(alice)).anyMatch(line -> line.contains("containers is off."));
    assertThat(place(alice, containers, Material.CHEST)).isTrue();
    assertThat(rightClick(bob, containers)).isNotEqualTo(Event.Result.DENY);
    settings("containers on");
    settings("doors off");
    assertThat(place(alice, doors, Material.IRON_DOOR)).isTrue();
    assertThat(rightClick(bob, doors)).isNotEqualTo(Event.Result.DENY);
    assertThat(place(alice, gate, Material.OAK_FENCE_GATE)).isTrue();
    assertThat(rightClick(bob, gate)).isNotEqualTo(Event.Result.DENY);
    var chest = next();
    assertThat(place(alice, chest, Material.CHEST)).isTrue();
    assertThat(rightClick(bob, chest)).isEqualTo(Event.Result.DENY);
  }

  @Test
  void theMasterSwitchStopsEverythingAndNolockIsTheSameSwitch() {
    settings("autolock off");
    var barrel = next();
    assertThat(place(alice, barrel, Material.BARREL)).isTrue();
    assertThat(rightClick(bob, barrel)).isNotEqualTo(Event.Result.DENY);

    assertThat(server.dispatchCommand(alice, "lock mode nolock")).isTrue();
    tick();
    assertThat(messages(alice)).anyMatch(line -> line.contains("nolock is off."));
    var again = next();
    assertThat(place(alice, again, Material.BARREL)).isTrue();
    assertThat(rightClick(bob, again)).isEqualTo(Event.Result.DENY);
  }

  @Test
  void aFriendOpensButCannotBreakAndTurningFriendAccessOffKeepsThemOut() {
    aliceFriends.add(bob.getUniqueId());
    plugin.services.provide(Friends.class, friends);
    var shared = next();
    assertThat(place(alice, shared, Material.BARREL)).isTrue();

    assertThat(rightClick(bob, shared)).isNotEqualTo(Event.Result.DENY);
    assertThat(call(new BlockBreakEvent(shared, bob)).isCancelled()).isTrue();

    settings("friends off");
    var private_ = next();
    assertThat(place(alice, private_, Material.BARREL)).isTrue();
    assertThat(rightClick(bob, private_)).isEqualTo(Event.Result.DENY);
  }

  @Test
  void friendBulkSwitchRequiresConfirmationAndUndoRestoresEveryMatchingLock() {
    var inbox = new Inbox(new ArrayList<>());
    plugin.services.provide(Recap.class, inbox);
    aliceFriends.add(bob.getUniqueId());
    plugin.services.provide(Friends.class, friends);
    var first = next();
    var second = next();
    assertThat(place(alice, first, Material.BARREL)).isTrue();
    assertThat(place(alice, second, Material.BARREL)).isTrue();
    assertThat(server.dispatchCommand(alice, "lock all friends off everywhere")).isTrue();
    tick();
    assertThat(messages(alice)).anyMatch(line -> line.contains("2 will change"));
    assertThat(inbox.updates()).isEmpty();
    assertThat(rightClick(bob, first)).isNotEqualTo(Event.Result.DENY);
    tick(); // let the first container-open activity timestamp finish saving
    assertThat(server.dispatchCommand(alice, "lock apply 1")).isTrue();
    tick();
    assertThat(messages(alice)).anyMatch(line -> line.contains("Saved changes"));
    assertThat(rightClick(bob, first)).isEqualTo(Event.Result.DENY);
    assertThat(rightClick(bob, second)).isEqualTo(Event.Result.DENY);
    assertThat(inbox.updates()).containsExactly(receipt("remove", 2));
    server.dispatchCommand(alice, "lock undo");
    tick();
    server.dispatchCommand(alice, "lock apply 2");
    tick();
    assertThat(messages(alice)).anyMatch(line -> line.contains("Saved changes"));
    assertThat(rightClick(bob, first)).isNotEqualTo(Event.Result.DENY);
    assertThat(rightClick(bob, second)).isNotEqualTo(Event.Result.DENY);
    assertThat(inbox.updates()).containsExactly(receipt("remove", 2), receipt("open", 2));
  }

  @Test
  void groupReceiptOnlyGoesToMembersWhoseEffectiveAccessChanges() throws InterruptedException {
    server.dispatchCommand(alice, "town invite Bob");
    awaitLine(bob, "Alice invited you to Aegis.");
    server.dispatchCommand(bob, "town accept Aegis");
    awaitLine(bob, "You joined Aegis.");
    var inbox = new Inbox(new ArrayList<>());
    plugin.services.provide(Recap.class, inbox);
    aliceFriends.add(bob.getUniqueId());
    plugin.services.provide(Friends.class, friends);
    var chest = block(179, Y, Z);
    assertThat(place(alice, chest, Material.BARREL)).isTrue();
    for (var command : List.of("lock all friends off here", "lock apply 1")) {
      assertThat(server.dispatchCommand(alice, command)).isTrue();
      tick();
    }
    assertThat(inbox.updates()).isEmpty();
    assertThat(rightClick(bob, chest)).isNotEqualTo(Event.Result.DENY);
    tick();
    for (var command : List.of("lock all town off here", "lock apply 2")) {
      assertThat(server.dispatchCommand(alice, command)).isTrue();
      tick();
    }
    assertThat(rightClick(bob, chest)).isEqualTo(Event.Result.DENY);
    assertThat(inbox.updates()).containsExactly(receipt("remove", 1));
  }

  @Test
  void committedNamedGrantReachesTheRecipientEvenWhenItsOwnerDisconnectsBeforeDelivery() {
    var inbox = new Inbox(new ArrayList<>());
    plugin.services.provide(Recap.class, inbox);
    var chest = next();
    assertThat(place(alice, chest, Material.BARREL)).isTrue();
    assertThat(server.dispatchCommand(alice, "lock all trust Bob move everywhere")).isTrue();
    tick();
    assertThat(messages(alice)).anyMatch(line -> line.contains("will change"));
    assertThat(server.dispatchCommand(alice, "lock apply 1")).isTrue();
    assertThat(inbox.updates()).isEmpty();
    alice.disconnect();
    tick();
    assertThat(alice.isOnline()).isFalse();
    assertThat(rightClick(bob, chest)).isNotEqualTo(Event.Result.DENY);
    assertThat(inbox.updates()).containsExactly(receipt("move", 1));
  }

  @Test
  void undoReportsOnlyRestoredNamedGrantsAndKeepsTheirOriginalDeadline() {
    var inbox = new Inbox(new ArrayList<>());
    plugin.services.provide(Recap.class, inbox);
    assertThat(place(alice, next(), Material.BARREL)).isTrue();
    for (var command :
        List.of(
            "lock all trust Bob admin 30m everywhere",
            "lock apply 1",
            "lock all untrust Bob everywhere",
            "lock apply 2",
            "lock undo",
            "lock apply 3")) {
      assertThat(server.dispatchCommand(alice, command)).isTrue();
      tick();
    }
    assertThat(inbox.updates()).hasSize(3);
    var original = inbox.updates().getFirst();
    assertThat(original.action()).isEqualTo("admin");
    assertThat(original.batch().until()).isPresent();
    assertThat(inbox.updates()).containsExactly(original, receipt("remove", 1), original);
  }

  @Test
  void aNonFriendCannotOpenAndWithoutTheFriendsModuleNobodyIs() {
    var barrel = next();
    assertThat(place(alice, barrel, Material.BARREL)).isTrue();

    assertThat(rightClick(bob, barrel)).isEqualTo(Event.Result.DENY);
    plugin.services.provide(Friends.class, friends);
    assertThat(rightClick(bob, barrel)).isEqualTo(Event.Result.DENY);
  }

  @Test
  void theFirstAutoLockSaysWhatItDidWithAClickToTheSettingsOnce() {
    assertThat(place(alice, next(), Material.BARREL)).isTrue();

    var first = new ArrayList<net.kyori.adventure.text.Component>();
    for (var message = alice.nextComponentMessage();
        message != null;
        message = alice.nextComponentMessage()) {
      first.add(message);
    }
    var tip =
        first.stream()
            .filter(line -> plain(line).contains("Click to change what auto-locks:"))
            .toList();
    assertThat(tip).hasSize(1);
    assertThat(plain(tip.getFirst()))
        .isEqualTo(
            "[Locks]: Locked for you, your town and your friends. Town and camp mates can open it."
                + " To stop that, look at it and use /lock share off. New friends can open this too. Click to change what"
                + " auto-locks: /lock settings [Share a lock]");
    assertThat(clickCommands(tip.getFirst()))
        .containsExactly("/lock share off", "/lock settings", "/lock menu");

    assertThat(place(alice, next(), Material.BARREL)).isTrue();
    assertThat(messages(alice)).noneMatch(line -> line.contains("Click to change"));
  }

  @Test
  void theTipDescribesWhoTheLockOpensFor() {
    settings("town off");
    settings("friends off");
    messages(alice);

    assertThat(place(alice, next(), Material.BARREL)).isTrue();

    assertThat(messages(alice))
        .anyMatch(line -> line.startsWith("[Locks]: Locked for you. Click to change"));
  }

  @Test
  void aKindThatDoesNotLockDoesNotUseUpTheTip() {
    settings("containers off");
    messages(alice);
    assertThat(place(alice, next(), Material.BARREL)).isTrue();
    assertThat(messages(alice)).noneMatch(line -> line.contains("Click to change"));

    settings("containers on");
    messages(alice);
    assertThat(place(alice, next(), Material.BARREL)).isTrue();
    assertThat(messages(alice)).anyMatch(line -> line.contains("Click to change"));
  }

  private static List<String> clickCommands(net.kyori.adventure.text.Component component) {
    var commands = new ArrayList<String>();
    collect(component, commands);
    return commands;
  }

  private static void collect(net.kyori.adventure.text.Component component, List<String> out) {
    var click = component.clickEvent();
    if (click != null && ClickEvent.Action.RUN_COMMAND.equals(click.action())) {
      out.add(((ClickEvent.Payload.Text) click.payload()).value());
    }
    component.children().forEach(child -> collect(child, out));
  }
}
