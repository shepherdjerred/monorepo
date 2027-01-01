package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackageDraft;
import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackagePerk;
import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackageState;
import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackageTier;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** Server-owned 27-slot draft chest menu for Colosseum Care Packages. */
final class CarePackageMenu {

  static final int[] CHOICE_SLOTS = {11, 13, 15};
  static final int[] HEADER_SLOTS = {2, 4, 6};
  static final int REROLL_SLOT = 22;
  static final int BUILD_SLOT = 18;
  private static final int SIZE = 27;

  private static final class Holder implements InventoryHolder {
    private final UUID owner;
    private @Nullable Inventory inventory;

    Holder(UUID owner) {
      this.owner = owner;
    }

    @Override
    public Inventory getInventory() {
      if (inventory == null) {
        throw new IllegalStateException("Care package menu is not built");
      }
      return inventory;
    }
  }

  private final Server server;

  CarePackageMenu(Server server) {
    this.server = server;
  }

  static boolean isMenu(@Nullable Inventory inventory) {
    return inventory != null && inventory.getHolder() instanceof Holder;
  }

  boolean owns(UUID player, @Nullable Inventory inventory) {
    return inventory != null
        && inventory.getHolder() instanceof Holder holder
        && holder.owner.equals(player);
  }

  void open(Player player, CarePackageDraft draft, CarePackageState state) {
    var holder = new Holder(player.getUniqueId());
    var title =
        Component.text(
            ArenaCopy.carePackageMenuTitle(
                draft.tier().title(), draft.wave(), draft.options().size()),
            tierColor(draft.tier()));
    var inventory = server.createInventory(holder, SIZE, title);
    holder.inventory = inventory;
    populate(inventory, draft, state);
    player.openInventory(inventory);
  }

  void populate(Inventory inventory, CarePackageDraft draft, CarePackageState state) {
    inventory.clear();
    var filler = pane(Material.BLACK_STAINED_GLASS_PANE, " ");
    for (var slot = 0; slot < SIZE; slot++) {
      inventory.setItem(slot, filler);
    }
    var badge = pane(tierPane(draft.tier()), ArenaCopy.carePackageBadgeTitle(draft.tier().title()));
    for (var i = 0; i < draft.options().size() && i < CHOICE_SLOTS.length; i++) {
      inventory.setItem(HEADER_SLOTS[i], badge);
      inventory.setItem(CHOICE_SLOTS[i], perkIcon(draft.options().get(i)));
    }
    inventory.setItem(BUILD_SLOT, buildSummary(state));
    inventory.setItem(REROLL_SLOT, rerollIcon(state.rerolls()));
  }

  /** Choice index (0..2) if {@code rawSlot} is one of the option slots, otherwise -1. */
  static int choiceIndex(int rawSlot) {
    for (var i = 0; i < CHOICE_SLOTS.length; i++) {
      if (CHOICE_SLOTS[i] == rawSlot) {
        return i;
      }
    }
    return -1;
  }

  private static ItemStack perkIcon(CarePackagePerk perk) {
    var material = Material.matchMaterial(perk.icon());
    var stack = ItemStack.of(material == null ? Material.CHEST : material);
    var color = tierColor(perk.tier());
    stack.editMeta(meta -> {
      meta.displayName(
          Component.text(perk.title(), color)
              .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE)
              .decoration(TextDecoration.BOLD, TextDecoration.State.TRUE));
      var lore = new ArrayList<Component>();
      lore.add(
          Component.text(
                  ArenaCopy.carePackagePerkTierLabel(perk.tier().title()), NamedTextColor.GRAY)
              .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE));
      for (var line : wrap(perk.description(), 34)) {
        lore.add(
            Component.text(line, NamedTextColor.WHITE)
                .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE));
      }
      lore.add(
          Component.text(ArenaCopy.carePackageClickToClaim(), NamedTextColor.GREEN)
              .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE));
      meta.lore(lore);
      meta.setEnchantmentGlintOverride(true);
    });
    return stack;
  }

  private static ItemStack rerollIcon(int rerolls) {
    var stack = ItemStack.of(rerolls > 0 ? Material.AMETHYST_SHARD : Material.BARRIER);
    stack.editMeta(meta -> {
      meta.displayName(
          Component.text(
                  rerolls > 0
                      ? ArenaCopy.carePackageRerollTitle(rerolls)
                      : ArenaCopy.carePackageRerollNoneTitle(),
                  rerolls > 0 ? NamedTextColor.LIGHT_PURPLE : NamedTextColor.DARK_GRAY)
              .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE));
      meta.lore(
          List.of(
              Component.text(
                      rerolls > 0
                          ? ArenaCopy.carePackageRerollLore()
                          : ArenaCopy.carePackageRerollNoneLore(),
                      NamedTextColor.GRAY)
                  .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE)));
      if (rerolls > 0) {
        meta.setEnchantmentGlintOverride(true);
      }
    });
    return stack;
  }

  private static ItemStack buildSummary(CarePackageState state) {
    var stack = ItemStack.of(Material.HEART_OF_THE_SEA);
    stack.editMeta(meta -> {
      meta.displayName(
          Component.text(ArenaCopy.carePackageBuildTitle(), NamedTextColor.GOLD)
              .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE));
      var lore = new ArrayList<Component>();
      lore.add(
          Component.text(
                  ArenaCopy.carePackageBuildHearts(
                      state.heartContainers(), (int) (state.targetMaxHealth() / 2)),
                  NamedTextColor.RED)
              .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE));
      lore.add(
          Component.text(
                  ArenaCopy.carePackageBuildPending(state.pendingCount()), NamedTextColor.AQUA)
              .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE));
      if (state.owned().isEmpty()) {
        lore.add(
            Component.text(ArenaCopy.carePackageBuildNoPerks(), NamedTextColor.GRAY)
                .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE));
      } else {
        for (var perk : state.owned()) {
          lore.add(
              Component.text(
                      ArenaCopy.carePackageBuildPerkEntry(perk.title()), tierColor(perk.tier()))
                  .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE));
        }
      }
      meta.lore(lore);
    });
    return stack;
  }

  private static ItemStack pane(Material material, String name) {
    var stack = ItemStack.of(material);
    stack.editMeta(meta ->
        meta.displayName(
            Component.text(name, NamedTextColor.GRAY)
                .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE)));
    return stack;
  }

  private static Material tierPane(CarePackageTier tier) {
    return switch (tier) {
      case IRON -> Material.LIGHT_GRAY_STAINED_GLASS_PANE;
      case DIAMOND -> Material.LIGHT_BLUE_STAINED_GLASS_PANE;
      case NETHERITE -> Material.ORANGE_STAINED_GLASS_PANE;
    };
  }

  private static NamedTextColor tierColor(CarePackageTier tier) {
    return switch (tier) {
      case IRON -> NamedTextColor.WHITE;
      case DIAMOND -> NamedTextColor.AQUA;
      case NETHERITE -> NamedTextColor.GOLD;
    };
  }

  private static List<String> wrap(String text, int width) {
    var lines = new ArrayList<String>();
    var current = new StringBuilder();
    for (var word : text.split(" ", -1)) {
      if (!current.isEmpty() && current.length() + 1 + word.length() > width) {
        lines.add(current.toString());
        current.setLength(0);
      }
      if (!current.isEmpty()) {
        current.append(' ');
      }
      current.append(word);
    }
    if (!current.isEmpty()) {
      lines.add(current.toString());
    }
    return lines;
  }
}
