package com.shepherdjerred.thestorm.titles.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleDefinition;
import com.shepherdjerred.thestorm.titles.domain.TitleProgressSnapshot;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import com.shepherdjerred.thestorm.titles.domain.TitlesCopy;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

/** 54-slot paginated Chest GUI for viewing, equipping, and clearing chat titles. */
public final class TitleMenu {

  public static final int SIZE = 54;
  public static final int PAGE_SIZE = 45;
  public static final int PREV_PAGE_SLOT = 45;
  public static final int CLEAR_SLOT = 49;
  public static final int NEXT_PAGE_SLOT = 53;

  private final TitleRuntime runtime;

  public TitleMenu(TitleRuntime runtime) {
    this.runtime = runtime;
  }

  /** Asynchronously loads {@code player}'s progression snapshot and opens the Titles menu. */
  public void open(Player player, int requestedPage) {
    var _ =
        runtime
            .snapshot(player)
            .whenCompleteAsync(
                (snap, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  var resolved =
                      failure == null && snap != null ? snap : TitleProgressSnapshot.empty();
                  render(player, resolved, requestedPage);
                },
                runtime.context().scheduler().mainThread());
  }

  /** Handles a click inside the top inventory of a {@link TitleMenuHolder}. */
  public void handleClick(Player player, TitleMenuHolder holder, int rawSlot) {
    if (rawSlot == CLEAR_SLOT) {
      runtime.clear(player);
      player.closeInventory();
      return;
    }
    if (rawSlot == PREV_PAGE_SLOT && holder.page() > 0) {
      open(player, holder.page() - 1);
      return;
    }
    if (rawSlot == NEXT_PAGE_SLOT && holder.page() + 1 < holder.totalPages()) {
      open(player, holder.page() + 1);
      return;
    }
    var titleId = holder.titleSlots().get(rawSlot);
    if (titleId != null) {
      runtime.equip(player, titleId);
      player.closeInventory();
    }
  }

  private void render(Player player, TitleProgressSnapshot snapshot, int requestedPage) {
    var unlocked = runtime.heldIds(player.getUniqueId(), snapshot);
    var ordered = orderTitles(player, unlocked);
    int totalPages = Math.max(1, (ordered.size() + PAGE_SIZE - 1) / PAGE_SIZE);
    int page = Math.clamp(requestedPage, 0, totalPages - 1);
    int start = page * PAGE_SIZE;
    int end = Math.min(ordered.size(), start + PAGE_SIZE);

    var slots = new LinkedHashMap<Integer, String>();
    for (int i = start; i < end; i++) {
      slots.put(i - start, ordered.get(i).id());
    }

    var holder = new TitleMenuHolder(page, totalPages, slots);
    var title = Component.text(TitlesCopy.menuTitle(page + 1, totalPages), HouseStyle.BRAND);
    var inventory = runtime.context().plugin().getServer().createInventory(holder, SIZE, title);
    holder.bind(inventory);

    String equippedId = runtime.equippedId(player.getUniqueId());
    for (int i = start; i < end; i++) {
      var def = ordered.get(i);
      boolean isUnlocked = unlocked.contains(def.id());
      boolean isEquipped = def.id().equals(equippedId);
      inventory.setItem(
          i - start,
          titleItem(
              def,
              runtime.styled(player.getUniqueId(), def),
              new Standing(isUnlocked, isEquipped),
              runtime.unlockOf(player.getUniqueId(), def.id())));
    }
    populateControls(inventory, page, totalPages);
    player.openInventory(inventory);
  }

  private List<TitleDefinition> orderTitles(Player player, Set<String> unlocked) {
    var result = new ArrayList<TitleDefinition>(TitleCatalog.all().size());
    for (var def : TitleCatalog.all()) {
      if (unlocked.contains(def.id())) {
        result.add(def);
      }
    }
    unlocked.stream()
        .sorted()
        .map(id -> runtime.definition(player.getUniqueId(), id))
        .flatMap(Optional::stream)
        .filter(def -> !TitleCatalog.all().contains(def))
        .forEach(result::add);
    for (var def : TitleCatalog.all()) {
      if (!unlocked.contains(def.id())) {
        result.add(def);
      }
    }
    return result;
  }

  private record Standing(boolean unlocked, boolean equipped) {}

  private ItemStack titleItem(
      TitleDefinition def, Component styled, Standing standing, Optional<TitleUnlock> unlock) {
    if (standing.equipped()) {
      return item(
          Material.NETHER_STAR,
          styled,
          heldLore(Component.text(TitlesCopy.menuEquipped(), NamedTextColor.GOLD), def, unlock));
    }
    if (standing.unlocked()) {
      return item(
          Material.NAME_TAG,
          styled,
          heldLore(Component.text(TitlesCopy.menuUnlocked(), NamedTextColor.GREEN), def, unlock));
    }
    return item(
        Material.GRAY_DYE,
        Component.text(def.displayName(), NamedTextColor.DARK_GRAY),
        List.of(
            Component.text(TitlesCopy.menuLocked(), NamedTextColor.RED),
            Component.text(
                TitlesCopy.menuRequirement(def.meta().requirementHint()), NamedTextColor.GRAY)));
  }

  private List<Component> heldLore(
      Component status, TitleDefinition def, Optional<TitleUnlock> unlock) {
    var lore = new ArrayList<Component>();
    lore.add(status);
    lore.add(Component.text(def.meta().requirementHint(), NamedTextColor.GRAY));
    unlock.ifPresent(found -> lore.add(runtime.text().earned(found)));
    return List.copyOf(lore);
  }

  private void populateControls(Inventory inventory, int page, int totalPages) {
    if (page > 0) {
      inventory.setItem(
          PREV_PAGE_SLOT,
          item(
              Material.ARROW,
              Component.text(TitlesCopy.menuPreviousPage(), NamedTextColor.YELLOW),
              List.of(Component.text(TitlesCopy.menuGoToPage(page), NamedTextColor.GRAY))));
    }
    inventory.setItem(
        CLEAR_SLOT,
        item(
            Material.BARRIER,
            Component.text(TitlesCopy.menuClearTitle(), NamedTextColor.RED),
            List.of(Component.text(TitlesCopy.menuClearTitleLore(), NamedTextColor.GRAY))));
    if (page + 1 < totalPages) {
      inventory.setItem(
          NEXT_PAGE_SLOT,
          item(
              Material.ARROW,
              Component.text(TitlesCopy.menuNextPage(), NamedTextColor.YELLOW),
              List.of(Component.text(TitlesCopy.menuGoToPage(page + 2), NamedTextColor.GRAY))));
    }
  }

  private ItemStack item(Material material, Component name, List<Component> lore) {
    var stack = ItemStack.of(material);
    var meta = stack.getItemMeta();
    if (meta != null) {
      meta.displayName(name.decoration(TextDecoration.ITALIC, false));
      meta.lore(lore.stream().map(line -> line.decoration(TextDecoration.ITALIC, false)).toList());
      stack.setItemMeta(meta);
    }
    return stack;
  }
}
