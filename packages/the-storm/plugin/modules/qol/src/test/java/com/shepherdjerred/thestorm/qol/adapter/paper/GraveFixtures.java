package com.shepherdjerred.thestorm.qol.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.qol.domain.grave.GraveContents;
import com.shepherdjerred.thestorm.qol.domain.grave.GraveItem;
import com.shepherdjerred.thestorm.qol.domain.grave.GravePos;
import java.util.OptionalInt;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.TextDisplay;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class GraveFixtures {
  private GraveFixtures() {}

  static ItemStack arenaItem(Material type) {
    var stack = new ItemStack(type);
    var meta = stack.getItemMeta();
    meta.getPersistentDataContainer()
        .set(new NamespacedKey("thestorm", "arena_item"), PersistentDataType.BOOLEAN, true);
    stack.setItemMeta(meta);
    return stack;
  }

  static String plain(TextDisplay display) {
    return PlainTextComponentSerializer.plainText().serialize(display.text());
  }

  static void holdsAlicesKit(GraveContents contents) {
    assertThat(contents.grave().ownerName()).isEqualTo("Alice");
    assertThat(contents.grave().pos()).isEqualTo(new GravePos("world", 0, 5, 0));
    assertThat(contents.grave().replaced()).isEqualTo("minecraft:air");
    assertThat(contents.items())
        .extracting(GraveItem::slot)
        .containsExactlyInAnyOrder(OptionalInt.of(0), OptionalInt.of(5), OptionalInt.of(39));
  }

  /** Alice, carrying a sword, a stack of dirt and a helmet, at 0, 5, 0. */
  static PlayerMock aliceWithKit(QolHarness harness) {
    var alice = harness.playerAt("Alice", 0, 0);
    alice.getInventory().setItem(0, new ItemStack(Material.DIAMOND_SWORD));
    alice.getInventory().setItem(5, new ItemStack(Material.DIRT, 64));
    alice.getInventory().setHelmet(new ItemStack(Material.IRON_HELMET));
    return alice;
  }
}
