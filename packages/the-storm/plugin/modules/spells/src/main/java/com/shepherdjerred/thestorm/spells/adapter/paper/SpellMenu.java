package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.spells.domain.Paging;
import com.shepherdjerred.thestorm.spells.domain.RefusalText;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.cast.CooldownKey;
import com.shepherdjerred.thestorm.spells.domain.config.Spellbook;
import com.shepherdjerred.thestorm.tracks.app.Track;
import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.ItemLore;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/**
 * The {@code /spells} chest menu. The top row holds one tab per Spellcaster tier, the middle four
 * rows a page of that tier's spells, and the bottom row the page arrows. Each spell shows its tier,
 * reagents and cooldown, whether the viewer may use it, and its cooldown remaining; clicking one
 * binds a focus as {@code /spells bind} does.
 */
final class SpellMenu {

  static final int SIZE = 54;
  static final int FIRST_TAB = 2;
  static final int FIRST_SPELL = 9;
  static final int SPELLS_PER_PAGE = 36;
  static final int PREVIOUS = 45;
  static final int PAGE = 49;
  static final int NEXT = 53;

  private final Server server;
  private final Spellbook book;
  private final Binder binder;
  private final SpellState state;
  private final InstantSource time;
  private final Say say;

  /**
   * What the menu reads and acts through.
   *
   * @param state cooldowns
   * @param time the clock cooldowns run on
   * @param say chat messages for binding
   */
  record Parts(SpellState state, InstantSource time, Say say) {}

  SpellMenu(Server server, Spellbook book, Binder binder, Parts parts) {
    this.server = server;
    this.book = book;
    this.binder = binder;
    this.state = parts.state();
    this.time = parts.time();
    this.say = parts.say();
  }

  /** Opens the menu on the viewer's own tier (tier I for the untrained). */
  void open(Player viewer) {
    open(viewer, Math.clamp(Access.tier(viewer), 1, Track.MAX_LEVEL), 1);
  }

  /** The enabled spells of {@code tier}, in {@link SpellKind} order. */
  List<SpellKind> spellsOf(int tier) {
    return Arrays.stream(SpellKind.values())
        .filter(kind -> book.entry(kind).enabled() && book.entry(kind).tier() == tier)
        .toList();
  }

  void open(Player viewer, int tier, int page) {
    var spells = spellsOf(tier);
    var paging =
        Paging.of(spells.size(), page, SPELLS_PER_PAGE)
            .orElseThrow(() -> new IllegalStateException("no page " + page + " of tier " + tier));
    var slots = new HashMap<Integer, SpellKind>();
    var shown = paging.slice(spells);
    for (var i = 0; i < shown.size(); i++) {
      slots.put(FIRST_SPELL + i, shown.get(i));
    }
    var holder = new SpellMenuHolder(tier, paging.page(), slots);
    var inventory =
        server.createInventory(
            holder,
            SIZE,
            Component.text(SpellsCopy.menuTitle(RefusalText.roman(tier)), HouseStyle.BRAND));
    holder.bind(inventory);
    for (var slot = 0; slot < SIZE; slot++) {
      if (slot < FIRST_SPELL || slot >= FIRST_SPELL + SPELLS_PER_PAGE) {
        inventory.setItem(slot, filler());
      }
    }
    for (var level = 1; level <= Track.MAX_LEVEL; level++) {
      inventory.setItem(FIRST_TAB + level - 1, tab(level, level == tier));
    }
    slots.forEach((slot, kind) -> inventory.setItem(slot, icon(viewer, kind)));
    if (shown.isEmpty()) {
      inventory.setItem(
          FIRST_SPELL, item(Material.BARRIER, line(SpellsCopy.menuEmpty(), NamedTextColor.GRAY)));
    }
    if (paging.hasPrevious()) {
      inventory.setItem(
          PREVIOUS, item(Material.ARROW, line(SpellsCopy.menuPrevious(), NamedTextColor.YELLOW)));
    }
    if (paging.hasNext()) {
      inventory.setItem(
          NEXT, item(Material.ARROW, line(SpellsCopy.menuNext(), NamedTextColor.YELLOW)));
    }
    inventory.setItem(
        PAGE,
        item(
            Material.PAPER,
            line(SpellsCopy.menuPage(paging.page(), paging.pages()), NamedTextColor.GRAY)));
    viewer.openInventory(inventory);
  }

  void click(Player viewer, SpellMenuHolder holder, int slot) {
    if (slot >= FIRST_TAB && slot < FIRST_TAB + Track.MAX_LEVEL) {
      var tier = slot - FIRST_TAB + 1;
      if (tier != holder.tier()) {
        open(viewer, tier, 1);
      }
      return;
    }
    var pages = Paging.of(spellsOf(holder.tier()).size(), 1, SPELLS_PER_PAGE).orElseThrow().pages();
    if (slot == PREVIOUS && holder.page() > 1) {
      open(viewer, holder.tier(), holder.page() - 1);
      return;
    }
    if (slot == NEXT && holder.page() < pages) {
      open(viewer, holder.tier(), holder.page() + 1);
      return;
    }
    holder.spellAt(slot).ifPresent(kind -> binder.request(viewer, kind, say));
  }

  private ItemStack tab(int tier, boolean selected) {
    var count = spellsOf(tier).size();
    var lore =
        List.of(
            line(SpellsCopy.menuTabCount(count), NamedTextColor.GRAY),
            selected
                ? line(SpellsCopy.menuTabShowing(), NamedTextColor.GREEN)
                : line(SpellsCopy.menuTabHint(RefusalText.roman(tier)), NamedTextColor.YELLOW));
    var tab =
        item(
            selected ? Material.ENCHANTED_BOOK : Material.BOOK,
            line(SpellsCopy.menuTab(RefusalText.roman(tier)), HouseStyle.BRAND));
    tab.setData(DataComponentTypes.LORE, ItemLore.lore(lore));
    return tab;
  }

  private ItemStack icon(Player viewer, SpellKind kind) {
    var entry = book.entry(kind);
    var refusal = binder.access(viewer, kind);
    var icon = ItemStack.of(Material.PAPER);
    icon.setData(DataComponentTypes.ITEM_MODEL, Key.key(entry.look().model()));
    icon.setData(DataComponentTypes.ITEM_NAME, SpellItems.text(entry.look().name()));
    icon.setData(DataComponentTypes.ENCHANTMENT_GLINT_OVERRIDE, refusal.isEmpty());
    var lore = new ArrayList<Component>();
    entry.look().lore().forEach(text -> lore.add(SpellItems.text(text)));
    lore.add(Component.empty());
    SpellItems.terms(entry).forEach(text -> lore.add(line(text, NamedTextColor.DARK_GRAY)));
    lore.add(Component.empty());
    if (refusal.isPresent()) {
      lore.add(
          line(SpellsCopy.menuLocked(RefusalText.describe(refusal.get())), NamedTextColor.RED));
    } else {
      lore.add(line(SpellsCopy.menuUsable(), NamedTextColor.GREEN));
      var remaining =
          state
              .cooldowns()
              .remaining(
                  new CooldownKey(viewer.getUniqueId(), entry.cooldownGroup()), time.instant());
      lore.add(
          remaining.isZero()
              ? line(SpellsCopy.menuReady(), NamedTextColor.GREEN)
              : line(
                  SpellsCopy.menuCooling(RefusalText.seconds(remaining)), NamedTextColor.YELLOW));
      lore.add(line(SpellsCopy.menuBindHint(), NamedTextColor.YELLOW));
    }
    icon.setData(DataComponentTypes.LORE, ItemLore.lore(lore));
    return icon;
  }

  private static ItemStack filler() {
    return item(Material.GRAY_STAINED_GLASS_PANE, Component.text(" "));
  }

  private static ItemStack item(Material material, Component name) {
    var item = ItemStack.of(material);
    item.setData(DataComponentTypes.ITEM_NAME, name);
    return item;
  }

  private static Component line(String text, TextColor color) {
    return Component.text(text, color).decoration(TextDecoration.ITALIC, false);
  }
}
