package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.essentials.app.ReturnItems;
import java.util.List;
import java.util.Objects;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.entity.Item;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class ReturnTokenTest {
  private ServerMock server;
  private PlayerMock player;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    server.addSimpleWorld("world");
    player = server.addPlayer();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private static List<String> lore(ItemStack item) {
    return Objects.requireNonNull(item.lore()).stream()
        .map(PlainTextComponentSerializer.plainText()::serialize)
        .toList();
  }

  private static String name(ItemStack item) {
    return PlainTextComponentSerializer.plainText()
        .serialize(Objects.requireNonNull(item.getItemMeta().displayName()));
  }

  @Test
  void theItemIsNamedAndExplainsWhatItDoes() {
    var item = ReturnToken.item(player, player.getLocation(), 4);
    assertThat(name(item)).isEqualTo("Return to Death Point");
    assertThat(lore(item))
        .containsExactly(
            "Right-click to teleport back to where you died. Free.",
            "You'll get 4 more after future deaths.",
            "Drop it if you don't need it.");
    assertThat(lore(ReturnToken.item(player, player.getLocation(), 0)))
        .contains("This is your last one.");
    assertThat(ReturnItems.isReturn(item)).isTrue();
    assertThat(ReturnItems.isReturn(new ItemStack(Material.RECOVERY_COMPASS))).isFalse();
  }

  @Test
  void onlyTheOwnerOwnsTheirReturn() {
    var other = server.addPlayer();
    var item = ReturnToken.item(player, player.getLocation(), 4);
    assertThat(ReturnToken.ownedBy(item, player.getUniqueId())).isTrue();
    assertThat(ReturnToken.ownedBy(item, other.getUniqueId())).isFalse();
    assertThat(ReturnToken.ownedBy(new ItemStack(Material.RECOVERY_COMPASS), player.getUniqueId()))
        .isFalse();
    assertThat(ReturnToken.ownedBy(null, player.getUniqueId())).isFalse();
  }

  @Test
  void itTakesTheRightMostFreeHotbarSlotWithoutMovingAnything() {
    var sword = new ItemStack(Material.DIAMOND_SWORD);
    var torches = new ItemStack(Material.TORCH, 32);
    player.getInventory().setItem(0, sword);
    player.getInventory().setItem(ReturnToken.PREFERRED_SLOT, torches);
    ReturnToken.place(player, ReturnToken.item(player, player.getLocation(), 4));
    assertThat(ReturnToken.marked(player.getInventory().getItem(8))).isTrue();
    assertThat(player.getInventory().getItem(0)).isEqualTo(sword);
    assertThat(player.getInventory().getItem(ReturnToken.PREFERRED_SLOT)).isEqualTo(torches);
  }

  @Test
  void itStaysOutOfTheHandANewPlayerStartsWith() {
    ReturnToken.place(player, ReturnToken.item(player, player.getLocation(), 4));
    assertThat(ReturnToken.marked(player.getInventory().getItem(ReturnToken.PREFERRED_SLOT)))
        .isTrue();
    assertThat(player.getInventory().getItem(0)).isNull();
  }

  @Test
  void aFullHotbarSendsItToTheMainInventoryAndANewOneReplacesTheOld() {
    var kept = new ItemStack(Material.DIAMOND, 64);
    for (var slot = 0; slot < 9; slot++) {
      player.getInventory().setItem(slot, kept.clone());
    }
    ReturnToken.place(player, ReturnToken.item(player, player.getLocation(), 4));
    assertThat(ReturnToken.marked(player.getInventory().getItem(9))).isTrue();
    ReturnToken.place(player, ReturnToken.item(player, player.getLocation(), 3));
    var returns =
        java.util.Arrays.stream(player.getInventory().getContents())
            .filter(ReturnToken::marked)
            .toList();
    assertThat(returns)
        .singleElement()
        .satisfies(
            item -> assertThat(lore(item)).contains("You'll get 3 more after future deaths."));
    for (var slot = 0; slot < 9; slot++) {
      assertThat(player.getInventory().getItem(slot)).isEqualTo(kept);
    }
  }

  @Test
  void aFullInventoryKeepsEveryItemAndDropsTheReturn() {
    var kept = new ItemStack(Material.DIAMOND, 64);
    for (var slot = 0; slot < 36; slot++) {
      player.getInventory().setItem(slot, kept.clone());
    }
    ReturnToken.place(player, ReturnToken.item(player, player.getLocation(), 4));
    for (var slot = 0; slot < 36; slot++) {
      assertThat(player.getInventory().getItem(slot)).isEqualTo(kept);
    }
    assertThat(player.getWorld().getEntitiesByClass(Item.class))
        .anyMatch(dropped -> ReturnToken.marked(dropped.getItemStack()));
  }
}
