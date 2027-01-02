package com.shepherdjerred.thestorm.arena;

import static com.shepherdjerred.thestorm.arena.ArenaHarness.messages;
import static com.shepherdjerred.thestorm.arena.DuelMenuPaperTest.click;
import static com.shepherdjerred.thestorm.arena.DuelMenuPaperTest.label;
import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Path;
import org.bukkit.Material;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.PotionMeta;
import org.bukkit.potion.PotionType;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class DuelWizardPaperTest {
  @TempDir Path directory;

  @Test
  void customGearImportPreviewAndRestoreUseOnlySupportedEquipment() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var guest = harness.server.addPlayer("Bob");
      var gear = ItemStack.of(Material.DIAMOND_SWORD);
      gear.editMeta(
          meta -> meta.displayName(net.kyori.adventure.text.Component.text("Survival only")));
      host.getInventory().setItem(1, gear);
      host.getInventory().setItem(2, ItemStack.of(Material.SHULKER_BOX));
      host.getInventory().setItemInOffHand(ItemStack.of(Material.SHIELD));
      host.performCommand("duel");
      click(host, 13, ClickType.LEFT);
      click(host, 49, ClickType.LEFT);
      click(host, 25, ClickType.LEFT);
      click(host, 21, ClickType.LEFT);
      var editor = host.getOpenInventory().getTopInventory();
      assertThat(requireNonNull(editor.getItem(37)).getType()).isEqualTo(Material.DIAMOND_SWORD);
      assertThat(requireNonNull(editor.getItem(37)).getItemMeta().hasDisplayName()).isFalse();
      assertThat(editor.contains(Material.SHULKER_BOX)).isFalse();
      assertThat(requireNonNull(editor.getItem(6)).getType()).isEqualTo(Material.SHIELD);
      assertThat(messages(host)).anyMatch(line -> line.contains("Skipped 1"));
      click(host, 36, ClickType.LEFT);
      click(host, 23, ClickType.LEFT);
      click(host, 2, ClickType.LEFT);
      click(host, 29, ClickType.RIGHT);
      click(host, 49, ClickType.LEFT);
      click(host, 50, ClickType.LEFT);
      click(host, 49, ClickType.LEFT);
      assertThat(label(host, 49)).contains("Custom kit");
      click(host, 49, ClickType.LEFT);
      guest.performCommand("duel copper-gulch");
      click(guest, 53, ClickType.LEFT);
      var preview = guest.getOpenInventory().getTopInventory();
      assertThat(requireNonNull(preview.getItem(36)).getAmount())
          .isEqualTo(Material.WIND_CHARGE.getMaxStackSize());
      click(guest, 37, ClickType.SHIFT_LEFT);
      assertThat(guest.getInventory().isEmpty()).isTrue();
      click(guest, 45, ClickType.LEFT);
      click(guest, 16, ClickType.LEFT);
      click(guest, 13, ClickType.LEFT);
      click(host, 13, ClickType.LEFT);
      harness.until(() -> guest.getInventory().contains(Material.WIND_CHARGE));
      assertThat(host.getInventory().getContents())
          .containsExactly(guest.getInventory().getContents());
      assertThat(host.getInventory().contains(Material.SHULKER_BOX)).isFalse();
      guest.performCommand("duel leave");
      harness.until(() -> host.getInventory().contains(Material.SHULKER_BOX));
      assertThat(host.getInventory().getItem(1)).isEqualTo(gear);
      assertThat(guest.getInventory().isEmpty()).isTrue();
    }
  }

  @Test
  void aFairKitCanBeCopiedEditedAndSavedWithoutGivingOutItsItems() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      host.performCommand("duel");
      click(host, 13, ClickType.LEFT);
      click(host, 49, ClickType.LEFT);
      click(host, 25, ClickType.LEFT);
      click(host, 23, ClickType.LEFT);
      click(host, 21, ClickType.LEFT);
      assertThat(label(host, 49)).contains("Alchemist");
      click(host, 49, ClickType.LEFT);
      click(host, 36, ClickType.LEFT);
      click(host, 33, ClickType.LEFT);
      click(host, 0, ClickType.LEFT);
      var sword = requireNonNull(host.getOpenInventory().getTopInventory().getItem(49));
      assertThat(sword.getEnchantments()).hasSize(1);
      click(host, 45, ClickType.LEFT);
      click(host, 49, ClickType.LEFT);
      click(host, 48, ClickType.LEFT);
      click(host, 0, ClickType.LEFT);
      click(host, 53, ClickType.LEFT);
      harness.until(() -> messages(host).stream().anyMatch(line -> line.contains("Saved A")));
      var result = host.getOpenInventory().getTopInventory();
      var potion = (PotionMeta) requireNonNull(result.getItem(37)).getItemMeta();
      assertThat(potion.getBasePotionType()).isEqualTo(PotionType.STRONG_HEALING);
      assertThat(requireNonNull(result.getItem(36)).getEnchantments())
          .isEqualTo(sword.getEnchantments());
      assertThat(host.getInventory().isEmpty()).isTrue();
    }
  }

  @Test
  void savingAMatchDraftDoesNotCreateALobby() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var guest = harness.server.addPlayer("Bob");
      host.performCommand("duel");
      click(host, 13, ClickType.LEFT);
      click(host, 20, ClickType.LEFT);
      click(host, 49, ClickType.LEFT);
      click(host, 49, ClickType.LEFT);
      click(host, 10, ClickType.LEFT);
      click(host, 49, ClickType.LEFT);
      click(host, 31, ClickType.LEFT);
      click(host, 0, ClickType.LEFT);
      click(host, 1, ClickType.LEFT);
      click(host, 53, ClickType.LEFT);
      harness.until(() -> messages(host).stream().anyMatch(line -> line.contains("Saved AB")));
      host.closeInventory();
      guest.performCommand("duel status");
      assertThat(messages(guest)).anyMatch(line -> line.contains("No duel at"));
      host.performCommand("duel");
      click(host, 27, ClickType.LEFT);
      harness.until(() -> host.getOpenInventory().getTopInventory().contains(Material.BOOK));
      assertThat(label(host, 0)).isEqualTo("AB");
      click(host, 0, ClickType.LEFT);
      click(host, 20, ClickType.LEFT);
      assertThat(label(host, 49)).contains("2v2", "Sword");
      click(host, 49, ClickType.LEFT);
      assertThat(label(host, 32)).endsWith("2");
    }
  }
}
