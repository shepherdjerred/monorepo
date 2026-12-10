package com.shepherdjerred.thestorm.creative.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.ItemSpawnEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** The "Leave Creative" door: where it goes, what right-click does, and that it never sticks. */
final class CreativeExitItemTest {

  private ServerMock server;
  private World world;
  private PlayerMock player;
  private final List<Player> left = new ArrayList<>();

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    world = server.addSimpleWorld("creative");
    var plugin = MockBukkit.createMockPlugin("TheStorm");
    server.getPluginManager().registerEvents(new CreativeExitItem(left::add), plugin);
    player = server.addPlayer("Visitor");
    player.teleport(world.getSpawnLocation());
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void theItemIsANamedDoorMarkedForCreative() {
    var item = CreativeExitItem.create();

    assertThat(item.getType()).isEqualTo(Material.OAK_DOOR);
    var meta = item.getItemMeta();
    assertThat(plain(Objects.requireNonNull(meta.displayName()))).isEqualTo("Leave Creative");
    assertThat(Objects.requireNonNull(meta.lore()))
        .extracting(CreativeExitItemTest::plain)
        .containsExactly("Right-click to go back to survival.", "Drop it if you don't need it.");
    assertThat(
            meta.getPersistentDataContainer().get(CreativeExitItem.KEY, PersistentDataType.BOOLEAN))
        .isTrue();
    assertThat(CreativeExitItem.KEY.asString()).isEqualTo("thestorm:creative_exit");
    assertThat(CreativeExitItem.marked(item)).isTrue();
    assertThat(CreativeExitItem.marked(new ItemStack(Material.OAK_DOOR))).isFalse();
    assertThat(CreativeExitItem.marked(null)).isFalse();
  }

  @Test
  void itGoesInTheLastHotbarSlotOnceAndNeverReplacesAnItem() {
    CreativeExitItem.give(player);
    CreativeExitItem.give(player);

    var inventory = player.getInventory();
    assertThat(CreativeExitItem.marked(inventory.getItem(CreativeExitItem.PREFERRED_SLOT)))
        .isTrue();
    assertThat(inventory.all(Material.OAK_DOOR)).hasSize(1);
  }

  @Test
  void anOccupiedLastSlotMovesItToTheFirstEmptyHotbarSlot() {
    var inventory = player.getInventory();
    var kept = new ItemStack(Material.DIAMOND_PICKAXE);
    inventory.setItem(CreativeExitItem.PREFERRED_SLOT, kept);
    inventory.setItem(0, new ItemStack(Material.STONE));

    CreativeExitItem.give(player);

    assertThat(inventory.getItem(CreativeExitItem.PREFERRED_SLOT)).isEqualTo(kept);
    assertThat(CreativeExitItem.marked(inventory.getItem(1))).isTrue();
  }

  @Test
  void aFullHotbarGetsNoItem() {
    var inventory = player.getInventory();
    for (var slot = 0; slot < 9; slot++) {
      inventory.setItem(slot, new ItemStack(Material.STONE));
    }

    CreativeExitItem.give(player);

    for (var slot = 0; slot < inventory.getSize(); slot++) {
      assertThat(CreativeExitItem.marked(inventory.getItem(slot))).isFalse();
    }
  }

  @Test
  void rightClickingTheItemLeavesAndUsesNothing() {
    var item = CreativeExitItem.create();
    player.getInventory().setItemInMainHand(item);

    var air = interact(Action.RIGHT_CLICK_AIR, item, EquipmentSlot.HAND);
    var block = interact(Action.RIGHT_CLICK_BLOCK, item, EquipmentSlot.HAND);

    assertThat(left).containsExactly(player, player);
    assertThat(air.useItemInHand()).isEqualTo(Event.Result.DENY);
    assertThat(block.useItemInHand()).isEqualTo(Event.Result.DENY);
    assertThat(block.useInteractedBlock()).isEqualTo(Event.Result.DENY);
  }

  @Test
  void leftClicksAndOtherItemsDoNotLeave() {
    var item = CreativeExitItem.create();
    player.getInventory().setItemInMainHand(item);

    interact(Action.LEFT_CLICK_AIR, item, EquipmentSlot.HAND);
    var plain =
        interact(Action.RIGHT_CLICK_AIR, new ItemStack(Material.OAK_DOOR), EquipmentSlot.HAND);

    assertThat(left).isEmpty();
    assertThat(plain.useItemInHand()).isNotEqualTo(Event.Result.DENY);
  }

  @Test
  void anItemInBothHandsLeavesOnce() {
    var item = CreativeExitItem.create();
    player.getInventory().setItemInMainHand(item);
    player.getInventory().setItemInOffHand(item.clone());

    interact(Action.RIGHT_CLICK_AIR, item, EquipmentSlot.HAND);
    var offHand = interact(Action.RIGHT_CLICK_AIR, item, EquipmentSlot.OFF_HAND);

    assertThat(left).containsExactly(player);
    assertThat(offHand.useItemInHand()).isEqualTo(Event.Result.DENY);
  }

  @Test
  void theItemNeverPlacesAsABlock() {
    var item = CreativeExitItem.create();
    var block = world.getBlockAt(0, 70, 0);
    var against = world.getBlockAt(0, 69, 0);
    var place =
        new BlockPlaceEvent(
            block, block.getState(), against, item, player, true, EquipmentSlot.HAND);
    var plainPlace =
        new BlockPlaceEvent(
            block,
            block.getState(),
            against,
            new ItemStack(Material.OAK_DOOR),
            player,
            true,
            EquipmentSlot.HAND);

    server.getPluginManager().callEvent(place);
    server.getPluginManager().callEvent(plainPlace);

    assertThat(place.isCancelled()).isTrue();
    assertThat(plainPlace.isCancelled()).isFalse();
  }

  @Test
  void aDroppedItemIsDeletedInsteadOfSpawning() {
    var location = player.getLocation();
    var exit = new ItemSpawnEvent(world.dropItem(location, CreativeExitItem.create()));
    var other = new ItemSpawnEvent(world.dropItem(location, new ItemStack(Material.OAK_DOOR)));

    server.getPluginManager().callEvent(exit);
    server.getPluginManager().callEvent(other);

    assertThat(exit.isCancelled()).isTrue();
    assertThat(other.isCancelled()).isFalse();
    assertThat(left).isEmpty();
  }

  private PlayerInteractEvent interact(Action action, ItemStack item, EquipmentSlot hand) {
    var clicked = action == Action.RIGHT_CLICK_BLOCK ? world.getBlockAt(0, 64, 0) : null;
    var event = new PlayerInteractEvent(player, action, item, clicked, BlockFace.UP, hand);
    server.getPluginManager().callEvent(event);
    return event;
  }

  private static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }
}
