package com.shepherdjerred.thestorm.quests.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.quests.domain.model.ItemMatch;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.Damageable;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class ItemStacksTest {
  private PlayerMock player;

  @BeforeEach
  void start() {
    player = MockBukkit.mock().addPlayer();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aPlainBowHandInSkipsEarlierModifiedBows() {
    var named = ItemStack.of(Material.BOW);
    named.editMeta(meta -> meta.customName(Component.text("Keepsake")));
    var enchanted = ItemStack.of(Material.BOW);
    enchanted.addEnchantment(Enchantment.POWER, 1);
    var worn = ItemStack.of(Material.BOW);
    worn.editMeta(Damageable.class, meta -> meta.setDamage(1));
    var inventory = player.getInventory();
    inventory.setItem(3, named);
    inventory.setItem(4, enchanted);
    inventory.setItem(5, worn);
    inventory.setItem(12, ItemStack.of(Material.BOW));

    var match = ItemMatch.of("BOW");
    assertThat(ItemStacks.count(player, match)).isEqualTo(1);
    assertThat(ItemStacks.take(player, match, 1)).containsExactly(ItemStack.of(Material.BOW));
    assertThat(inventory.getItem(3)).isEqualTo(named);
    assertThat(inventory.getItem(4)).isEqualTo(enchanted);
    assertThat(inventory.getItem(5)).isEqualTo(worn);
    assertThat(ItemStacks.count(player, match)).isZero();
  }

  @Test
  void aComponentHandInSkipsMoreValuableGear() {
    var match = new ItemMatch("BOW", Optional.empty(), Map.of("power", 1), Optional.empty());
    var exact = ItemStacks.make(match, 1).getFirst();
    var upgraded = exact.clone();
    upgraded.addEnchantment(Enchantment.POWER, 4);
    var named = exact.clone();
    named.editMeta(meta -> meta.customName(Component.text("Keepsake")));
    var inventory = player.getInventory();
    inventory.setItem(0, upgraded);
    inventory.setItem(1, named);
    inventory.setItem(2, exact.clone());
    assertThat(ItemStacks.count(player, match)).isOne();
    assertThat(ItemStacks.take(player, match, 1)).containsExactly(exact);
    assertThat(inventory.getItem(0)).isEqualTo(upgraded);
    assertThat(inventory.getItem(1)).isEqualTo(named);
  }

  @Test
  void aNamedQuestCannotTakeASpellWithTheRequestedName() {
    var paper = ItemStack.of(Material.PAPER);
    paper.editMeta(meta -> meta.customName(Component.text("Seal")));
    var focus = paper.clone();
    focus.editMeta(meta ->
        meta.getPersistentDataContainer()
            .set(new NamespacedKey("thestorm", "spell"), PersistentDataType.STRING, "fire"));
    var inventory = player.getInventory();
    inventory.setItem(0, focus);
    inventory.setItem(1, paper);

    var match = new ItemMatch("PAPER", Optional.of("Seal"), Map.of(), Optional.empty());
    assertThat(ItemStacks.count(player, match)).isEqualTo(1);
    assertThat(ItemStacks.take(player, match, 2)).containsExactly(paper);
    assertThat(inventory.getItem(0)).isEqualTo(focus);
  }

  @Test
  void aMaterialOnlyHandInAlsoProtectsCustomStackableItems() {
    var custom = ItemStack.of(Material.IRON_INGOT, 8);
    custom.editMeta(meta ->
        meta.getPersistentDataContainer()
            .set(new NamespacedKey("thestorm", "fixture"), PersistentDataType.BYTE, (byte) 1));
    var inventory = player.getInventory();
    inventory.setItem(0, custom);
    inventory.setItem(1, ItemStack.of(Material.IRON_INGOT, 3));

    var match = ItemMatch.of("IRON_INGOT");
    assertThat(ItemStacks.count(player, match)).isEqualTo(3);
    assertThat(ItemStacks.take(player, match, 2))
        .containsExactly(ItemStack.of(Material.IRON_INGOT, 2));
    assertThat(inventory.getItem(0)).isEqualTo(custom);
    assertThat(inventory.getItem(1)).isEqualTo(ItemStack.of(Material.IRON_INGOT));
  }
}
