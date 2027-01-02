package com.shepherdjerred.thestorm.core.item;

import static org.assertj.core.api.Assertions.assertThat;

import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.BlockFace;
import org.bukkit.event.Event;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class CustomItemWorldGuardTest {
  private final ServerMock server = MockBukkit.mock();
  private final CustomItemWorldGuard guard = new CustomItemWorldGuard();

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private static ItemStack tagged(String key) {
    var stack = ItemStack.of(Material.PAPER);
    stack.editPersistentDataContainer(
        data -> data.set(new NamespacedKey("thestorm", key), PersistentDataType.STRING, "example"));
    return stack;
  }

  @Test
  void attackIsStoppedBeforeDamageButEquipmentStillWorks() {
    var player = server.addPlayer();
    var target = server.addPlayer();
    for (var marker :
        java.util.List.of(
            "spell",
            "return_owner",
            "seasonal_item",
            "packed_shop",
            "starter_rtp_owner",
            "shard",
            "creative_exit",
            "field_guide",
            "kit_book")) {
      player.getInventory().setItemInMainHand(tagged(marker));
      var event = new PrePlayerAttackEntityEvent(player, target, true);
      guard.attack(event);
      assertThat(event.isCancelled()).as(marker).isTrue();
    }
    for (var marker : java.util.List.of("storm_tier", "arena_item", "rwf_item")) {
      var gear = tagged(marker);
      assertThat(CustomItems.isCustom(gear)).isTrue();
      player.getInventory().setItemInMainHand(gear);
      var event = new PrePlayerAttackEntityEvent(player, target, true);
      guard.attack(event);
      assertThat(event.isCancelled()).isFalse();
    }
    assertThat(CustomItems.isCustom(tagged("approved_name_hash"))).isFalse();
  }

  @Test
  void readingSurvivesButCannotAlsoActivateABlock() {
    var player = server.addPlayer();
    var stack = tagged("spell");
    stack.editPersistentDataContainer(data ->
        data.set(new NamespacedKey("thestorm", "spell_form"), PersistentDataType.STRING, "scroll"));
    var event =
        new PlayerInteractEvent(
            player, Action.RIGHT_CLICK_BLOCK, stack, player.getLocation().getBlock(), BlockFace.UP);
    guard.interact(event);
    assertThat(event.useInteractedBlock()).isEqualTo(Event.Result.DENY);
    assertThat(event.useItemInHand()).isNotEqualTo(Event.Result.DENY);
    event.setUseItemInHand(Event.Result.DENY);
    guard.interact(event);
    assertThat(event.useItemInHand()).isEqualTo(Event.Result.DENY);
  }
}
