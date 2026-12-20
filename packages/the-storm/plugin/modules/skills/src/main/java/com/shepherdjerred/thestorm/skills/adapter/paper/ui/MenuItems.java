package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;

/** Builds non-italicized Adventure display items for Skills Chest GUIs. */
final class MenuItems {

  private MenuItems() {}

  static ItemStack of(Material material, Component title, List<Component> lore) {
    return of(material, title, lore, false);
  }

  static ItemStack of(Material material, Component title, List<Component> lore, boolean glint) {
    var stack = ItemStack.of(material);
    stack.editMeta(meta -> {
      meta.displayName(noItalic(title));
      meta.lore(lore.stream().map(MenuItems::noItalic).toList());
      if (glint) {
        meta.setEnchantmentGlintOverride(true);
      }
    });
    return stack;
  }

  static ItemStack backButton() {
    return of(
        Material.ARROW,
        Component.text(SkillsCopy.menuBackTitle(), NamedTextColor.YELLOW),
        List.of(line(SkillsCopy.menuBackLore(), NamedTextColor.GRAY)));
  }

  static ItemStack filler() {
    return of(
        Material.GRAY_STAINED_GLASS_PANE, Component.text(" ", NamedTextColor.DARK_GRAY), List.of());
  }

  static Component line(String text, TextColor color) {
    return noItalic(Component.text(text, color));
  }

  static Component noItalic(Component component) {
    return component.decoration(TextDecoration.ITALIC, false);
  }
}
