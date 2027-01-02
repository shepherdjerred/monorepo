package com.shepherdjerred.thestorm.core.ui.menu;

import com.shepherdjerred.thestorm.core.domain.CoreCopy;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

/**
 * Opens shared chest menus. The first menu registers the one {@link MenuListener}; every later menu
 * reuses it. Main thread only.
 */
public final class Menus {

  private final Plugin plugin;
  private final Scheduler scheduler;
  private boolean listening;

  public Menus(Plugin plugin, Scheduler scheduler) {
    this.plugin = plugin;
    this.scheduler = scheduler;
  }

  /** Shows {@code page} to {@code player}, replacing whatever they had open. */
  public void open(Player player, MenuPage page) {
    if (!listening) {
      plugin.getServer().getPluginManager().registerEvents(new MenuListener(scheduler), plugin);
      listening = true;
    }
    var holder = new MenuHolder(player.getUniqueId(), page.buttons());
    var inventory = plugin.getServer().createInventory(holder, page.size(), page.title());
    holder.bind(inventory);
    page.buttons().forEach((slot, button) -> inventory.setItem(slot, button.icon()));
    player.openInventory(inventory);
  }

  /** Shows page {@code page} (from 0, clamped to the pages that exist) of {@code paging}. */
  public void open(Player player, Paging paging, int page) {
    open(player, page(paging, page));
  }

  /** Lays out page {@code page} of {@code paging}, with working navigation. */
  public MenuPage page(Paging paging, int page) {
    var shown = paging.clamp(page);
    var builder = MenuPage.builder(paging.title(), paging.rows());
    var first = shown * paging.perPage();
    var last = Math.min(paging.entries().size(), first + paging.perPage());
    for (var index = first; index < last; index++) {
      builder.set(index - first, paging.entries().get(index));
    }
    var navigation = (paging.rows() - 1) * MenuPage.WIDTH;
    paging
        .back()
        .ifPresent(action ->
            builder.set(
                navigation + Paging.BACK_COLUMN,
                MenuButton.of(nav(Material.ARROW, CoreCopy.menuBack()), action)));
    if (shown > 0) {
      builder.set(
          navigation + Paging.PREVIOUS_COLUMN,
          MenuButton.of(
              nav(Material.ARROW, CoreCopy.menuPrevious()),
              (player, click) -> open(player, paging, shown - 1)));
    }
    if (paging.pages() > 1) {
      builder.set(
          navigation + Paging.COUNTER_COLUMN,
          MenuButton.label(nav(Material.PAPER, CoreCopy.menuPage(shown + 1, paging.pages()))));
    }
    if (shown < paging.pages() - 1) {
      builder.set(
          navigation + Paging.NEXT_COLUMN,
          MenuButton.of(
              nav(Material.ARROW, CoreCopy.menuNext()),
              (player, click) -> open(player, paging, shown + 1)));
    }
    paging.footer().forEach((column, button) -> builder.set(navigation + column, button));
    return builder.build();
  }

  private static org.bukkit.inventory.ItemStack nav(Material material, String label) {
    return MenuButton.icon(material, Component.text(label, NamedTextColor.YELLOW), List.of());
  }
}
