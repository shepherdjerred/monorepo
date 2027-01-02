package com.shepherdjerred.thestorm.core.item;

import io.papermc.paper.datacomponent.DataComponentTypes;
import java.util.Set;
import java.util.function.Predicate;
import org.bukkit.NamespacedKey;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * Shared policy for existing Storm item identities. Names, lore and moderation stamps are not IDs.
 */
public final class CustomItems {
  private static final NamespacedKey FOCUS_OWNER = new NamespacedKey("thestorm", "spell_owner");
  private static final Set<String> PERSONAL =
      Set.of(
          "field_guide",
          "starter_rtp_owner",
          "return_owner",
          "creative_exit",
          "packed_shop",
          "packed_shop_token",
          "spell_owner",
          "spell_generation");
  private static final Set<String> TOKENS =
      Set.of("spell", "spell_form", "seasonal_item", "shard", "kit_book");
  private static final Set<String> EQUIPMENT =
      Set.of(
          "storm_tier",
          "storm_gear",
          "survival_run",
          "survival_upgrade",
          "survival_legendary",
          "survival_rarity",
          "survival_equipment_id",
          "care_package");

  private CustomItems() {}

  /** Exclude from material-only exchanges, recipes and objectives, including tagged equipment. */
  public static boolean isCustom(@Nullable ItemStack item) {
    return keys(item).stream()
        .anyMatch(key ->
            restricted(key) || match(key) || (storm(key) && EQUIPMENT.contains(key.getKey())));
  }

  /** Tokens have no vanilla gameplay use. Equipment and match kits have their own rules. */
  public static boolean isRestricted(@Nullable ItemStack item) {
    return keys(item).stream().anyMatch(CustomItems::restricted);
  }

  /** Non-transferable items, including temporary copies of otherwise tradable items. */
  public static boolean isPersonal(@Nullable ItemStack item) {
    return keys(item).stream()
        .anyMatch(key -> match(key) || (storm(key) && PERSONAL.contains(key.getKey())));
  }

  /** Includes hidden items supplied by clients and container transfers. */
  public static boolean containsCustom(@Nullable ItemStack item) {
    return contains(item, CustomItems::isCustom);
  }

  public static boolean containsPersonal(@Nullable ItemStack item) {
    return contains(item, CustomItems::isPersonal);
  }

  public static boolean containsBoundFocus(@Nullable ItemStack item) {
    return contains(item, stack -> keys(stack).contains(FOCUS_OWNER));
  }

  private static boolean contains(@Nullable ItemStack item, Predicate<ItemStack> matches) {
    if (item == null || item.isEmpty()) return false;
    if (matches.test(item)) return true;
    var bundle = item.getData(DataComponentTypes.BUNDLE_CONTENTS);
    if (bundle != null && bundle.contents().stream().anyMatch(child -> contains(child, matches)))
      return true;
    var container = item.getData(DataComponentTypes.CONTAINER);
    if (container != null
        && container.contents().stream().anyMatch(child -> contains(child, matches))) return true;
    var projectiles = item.getData(DataComponentTypes.CHARGED_PROJECTILES);
    if (projectiles != null
        && projectiles.projectiles().stream().anyMatch(child -> contains(child, matches)))
      return true;
    var remainder = item.getData(DataComponentTypes.USE_REMAINDER);
    return remainder != null && contains(remainder.transformInto(), matches);
  }

  /** Only bulk storage has interchangeable slots. Never put a shulker inside a shulker. */
  public static boolean canInsert(InventoryType type, ItemStack stack) {
    return switch (type) {
      case SHULKER_BOX ->
          !org.bukkit.Tag.SHULKER_BOXES.isTagged(stack.getType()) && !containsPersonal(stack);
      case CHEST, BARREL, HOPPER, ENDER_CHEST, PLAYER -> !containsPersonal(stack);
      case DISPENSER, DROPPER -> !containsCustom(stack);
      default -> false;
    };
  }

  /**
   * Paper may mutate the input to addItem. Keep the source untouched and return its exact
   * remainder.
   */
  public static int insert(Inventory inventory, ItemStack stack) {
    if (!canInsert(inventory.getType(), stack)) return stack.getAmount();
    return inventory.addItem(stack.clone()).values().stream().mapToInt(ItemStack::getAmount).sum();
  }

  private static boolean restricted(NamespacedKey key) {
    return storm(key) && (PERSONAL.contains(key.getKey()) || TOKENS.contains(key.getKey()));
  }

  private static boolean match(NamespacedKey key) {
    return storm(key)
        && (key.getKey().startsWith("arena_")
            || key.getKey().startsWith("rwf_")
            || key.getKey().startsWith("survival_")
            || key.getKey().equals("care_package"));
  }

  private static boolean storm(NamespacedKey key) {
    return key.getNamespace().equals("thestorm");
  }

  private static Set<NamespacedKey> keys(@Nullable ItemStack item) {
    return item == null || item.isEmpty() ? Set.of() : item.getPersistentDataContainer().getKeys();
  }
}
