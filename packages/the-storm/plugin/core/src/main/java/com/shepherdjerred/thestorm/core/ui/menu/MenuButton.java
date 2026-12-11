package com.shepherdjerred.thestorm.core.ui.menu;

import java.util.List;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;

/**
 * One slot of a menu: its icon and, unless it is decoration, what clicking it does.
 *
 * @param icon the item shown
 * @param action the click handler; empty for decoration
 */
public record MenuButton(ItemStack icon, Optional<MenuAction> action) {

  public MenuButton {
    icon = icon.clone();
  }

  /** A clickable button. */
  public static MenuButton of(ItemStack icon, MenuAction action) {
    return new MenuButton(icon, Optional.of(action));
  }

  /** A decoration that ignores clicks. */
  public static MenuButton label(ItemStack icon) {
    return new MenuButton(icon, Optional.empty());
  }

  /**
   * An icon named {@code title} with {@code lore} lines, neither italic (Minecraft italicizes
   * custom item names by default).
   */
  public static ItemStack icon(Material material, Component title, List<Component> lore) {
    var stack = ItemStack.of(material);
    stack.editMeta(meta -> {
      meta.displayName(plain(title));
      meta.lore(lore.stream().map(MenuButton::plain).toList());
    });
    return stack;
  }

  /** {@link #icon} with an enchantment glint, to mark the selected or active entry. */
  public static ItemStack glowing(Material material, Component title, List<Component> lore) {
    var stack = icon(material, title, lore);
    stack.editMeta(meta -> meta.setEnchantmentGlintOverride(true));
    return stack;
  }

  private static Component plain(Component component) {
    return component.decorationIfAbsent(TextDecoration.ITALIC, TextDecoration.State.FALSE);
  }
}
