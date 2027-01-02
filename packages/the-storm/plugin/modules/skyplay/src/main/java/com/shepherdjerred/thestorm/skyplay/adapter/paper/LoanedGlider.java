package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/** The glider every racer wears: the same for everyone, and nobody's to keep. */
final class LoanedGlider {

  private static final NamespacedKey KEY = new NamespacedKey("thestorm", "racing_glider");

  private LoanedGlider() {}

  static ItemStack create() {
    var glider = ItemStack.of(Material.ELYTRA);
    glider.editMeta(meta -> {
      meta.displayName(plain(SkyplayCopy.raceGliderName(), NamedTextColor.AQUA));
      meta.lore(List.of(plain(SkyplayCopy.raceGliderLore(), NamedTextColor.GRAY)));
      meta.setUnbreakable(true);
      meta.addEnchant(Enchantment.BINDING_CURSE, 1, true);
      meta.addEnchant(Enchantment.VANISHING_CURSE, 1, true);
      meta.getPersistentDataContainer().set(KEY, PersistentDataType.BYTE, (byte) 1);
    });
    return glider;
  }

  private static Component plain(String text, NamedTextColor color) {
    return Component.text(text, color)
        .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE);
  }

  static void wear(PlayerInventory inventory) {
    inventory.setChestplate(create());
  }

  static boolean is(@Nullable ItemStack item) {
    return item != null && item.getPersistentDataContainer().has(KEY, PersistentDataType.BYTE);
  }

  /** Takes every loaned glider out of {@code inventory}. */
  static void sweep(Inventory inventory) {
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      if (is(inventory.getItem(slot))) {
        inventory.setItem(slot, null);
      }
    }
  }

  /** What {@code inventory} holds besides the glider: another module gave it during the race. */
  static List<ItemStack> gifts(Inventory inventory) {
    var gifts = new ArrayList<ItemStack>();
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      var item = inventory.getItem(slot);
      if (item != null && !item.isEmpty() && !is(item)) {
        gifts.add(item.clone());
      }
    }
    return List.copyOf(gifts);
  }
}
