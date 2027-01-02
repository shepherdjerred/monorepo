package com.shepherdjerred.thestorm.arena.adapter.paper;

import static com.shepherdjerred.thestorm.arena.adapter.paper.DuelMenu.icon;
import static net.kyori.adventure.text.format.NamedTextColor.AQUA;
import static net.kyori.adventure.text.format.NamedTextColor.GOLD;
import static net.kyori.adventure.text.format.NamedTextColor.GRAY;
import static net.kyori.adventure.text.format.NamedTextColor.GREEN;
import static net.kyori.adventure.text.format.NamedTextColor.RED;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelItem;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.bukkit.Material;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.inventory.ItemStack;

/** Each click acts on a virtual slot and never on an item in the player's inventory. */
final class DuelKitEditor {
  private final DuelWizard wizard;
  private final Map<Integer, DuelItem> items;
  private String label;

  DuelKitEditor(DuelWizard wizard, Map<Integer, DuelItem> initial, String label) {
    this.wizard = wizard;
    items = new HashMap<>(initial);
    this.label = label;
  }

  static int position(int slot) {
    if (slot < 9) return slot + 36;
    if (slot < 36) return slot;
    return slot == 40 ? 6 : 39 - slot;
  }

  private static String name(int slot) {
    return switch (slot) {
      case 36 -> ArenaCopy.wizardFeet();
      case 37 -> ArenaCopy.wizardLegs();
      case 38 -> ArenaCopy.wizardChest();
      case 39 -> ArenaCopy.wizardHelmet();
      case 40 -> ArenaCopy.wizardOffhand();
      default -> slot < 9 ? ArenaCopy.wizardHotbar(slot + 1) : ArenaCopy.wizardInventory(slot - 8);
    };
  }

  void open() {
    var page = wizard.page(ArenaCopy.wizardCustom(), wizard::equipment);
    for (var i = 0; i <= 40; i++) {
      int slot = i;
      var recipe = items.get(slot);
      var placeholder =
          slot < 9 ? Material.CYAN_STAINED_GLASS_PANE : Material.GRAY_STAINED_GLASS_PANE;
      var stack =
          recipe == null ? icon(placeholder, GRAY, name(slot)) : DuelCatalog.build(slot, recipe);
      page.button(
          position(slot),
          stack,
          right -> {
            if (right && recipe != null) remove(slot);
            else edit(slot);
          });
    }
    page.getInventory()
        .setItem(8, icon(Material.PAPER, GOLD, ArenaCopy.wizardEdit(), ArenaCopy.wizardSame()));
    if (!items.isEmpty()) {
      page.button(
          48,
          icon(Material.WRITABLE_BOOK, AQUA, ArenaCopy.wizardSaveKit()),
          _ ->
              wizard.saveKit(
                  items,
                  label,
                  this::open,
                  saved -> {
                    label = saved;
                    open();
                  }));
      page.button(
          50, icon(Material.LIME_DYE, GREEN, ArenaCopy.wizardSelect()), _ -> wizard.apply(items));
    }
    page.open();
  }

  private void remove(int slot) {
    items.remove(slot);
    open();
  }

  private void edit(int slot) {
    var page = wizard.page(name(slot), this::open);
    if (slot < 36 || slot == 40) {
      category(
          page,
          19,
          slot,
          new Category(Material.IRON_SWORD, ArenaCopy.wizardWeapon(), DuelCatalog.WEAPONS));
      category(
          page,
          23,
          slot,
          new Category(Material.ARROW, ArenaCopy.wizardSupplies(), DuelCatalog.SUPPLIES));
      category(
          page,
          25,
          slot,
          new Category(Material.POTION, ArenaCopy.wizardPotions(), DuelCatalog.BOTTLES));
    }
    category(
        page,
        21,
        slot,
        new Category(Material.IRON_CHESTPLATE, ArenaCopy.wizardArmor(), DuelCatalog.ARMOR));
    var item = items.get(slot);
    if (item != null) {
      var preview = DuelCatalog.build(slot, item);
      page.getInventory().setItem(4, preview);
      page.button(31, icon(Material.RED_DYE, RED, ArenaCopy.wizardClear()), _ -> remove(slot));
      int max = preview.getMaxStackSize();
      if (max > 1)
        page.button(
            29,
            icon(
                Material.CHEST,
                AQUA,
                ArenaCopy.wizardAmount(item.amount()),
                ArenaCopy.duelMenuSwitch()),
            right -> {
              var amount = 1 + Math.floorMod(item.amount() - 1 + (right ? -1 : 1), max);
              items.put(
                  slot, new DuelItem(item.material(), amount, item.potion(), item.enchantments()));
              edit(slot);
            });
      if (!DuelCatalog.options(preview).isEmpty())
        page.button(
            33,
            icon(Material.ENCHANTED_BOOK, AQUA, ArenaCopy.wizardEnchant()),
            _ -> enchants(slot, item));
      page.button(49, icon(Material.LIME_DYE, GREEN, ArenaCopy.wizardConfirm()), _ -> open());
    }
    page.open();
  }

  private record Category(Material iconType, String title, List<Material> types) {}

  private void category(DuelMenu page, int position, int slot, Category category) {
    page.button(
        position,
        icon(category.iconType(), AQUA, category.title()),
        _ -> {
          var options = wizard.page(category.title(), () -> edit(slot));
          int index = 0;
          for (var type : category.types()) {
            if (!DuelCatalog.fits(slot, type)) continue;
            options.button(
                index++,
                ItemStack.of(type),
                _ -> {
                  if (DuelCatalog.BOTTLES.contains(type)) potions(slot, type);
                  else select(slot, new DuelItem(type.name(), 1, "", Map.of()));
                });
          }
          options.open();
        });
  }

  private void potions(int slot, Material type) {
    var page = wizard.page(ArenaCopy.wizardPotions(), () -> edit(slot));
    var index = 0;
    for (var potion : DuelCatalog.EFFECTS) {
      var item = new DuelItem(type.name(), 1, potion.name(), Map.of());
      page.button(index++, DuelCatalog.build(slot, item), _ -> select(slot, item));
    }
    page.open();
  }

  private void select(int slot, DuelItem item) {
    items.put(slot, item);
    edit(slot);
  }

  private void enchants(int slot, DuelItem item) {
    var page = wizard.page(ArenaCopy.wizardEnchant(), () -> edit(slot));
    var preview = DuelCatalog.build(slot, item);
    var index = 0;
    for (var enchant : DuelCatalog.options(preview)) {
      var level = preview.getEnchantmentLevel(enchant);
      var display =
          icon(
              level == 0 ? Material.BOOK : Material.ENCHANTED_BOOK,
              AQUA,
              ArenaCopy.wizardEnchant(),
              ArenaCopy.duelMenuSwitch());
      display.editMeta(meta ->
          meta.displayName(
              enchant.displayName(Math.max(1, level)).color(level == 0 ? GRAY : GREEN)));
      page.button(index++, display, right -> change(slot, item, enchant, right));
    }
    page.getInventory().setItem(49, preview);
    page.open();
  }

  private void change(int slot, DuelItem item, Enchantment enchant, boolean right) {
    var enchants = new HashMap<>(item.enchantments());
    var key = enchant.key().asString();
    var current = enchants.getOrDefault(key, 0);
    var next = Math.floorMod(current + (right ? -1 : 1), enchant.getMaxLevel() + 1);
    if (next == 0) enchants.remove(key);
    else enchants.put(key, next);
    var recipe = new DuelItem(item.material(), item.amount(), item.potion(), enchants);
    items.put(slot, recipe);
    enchants(slot, recipe);
  }
}
