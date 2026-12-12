package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.settings.domain.SettingCategory;
import com.shepherdjerred.thestorm.core.settings.domain.SettingDefinition;
import com.shepherdjerred.thestorm.core.settings.domain.SettingShortcut;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.ui.dialog.DialogText;
import com.shepherdjerred.thestorm.core.ui.dialog.Dialogs;
import com.shepherdjerred.thestorm.core.ui.dialog.Slider;
import com.shepherdjerred.thestorm.core.ui.menu.MenuButton;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.core.ui.menu.Paging;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.inventory.ItemStack;

/**
 * The {@code /settings} chest menu: categories and shortcuts first, then one page of settings per
 * category. A click moves a bool or enum to its next value, an int opens a slider, and a
 * right-click resets to the default. Every value goes through the shared registry.
 */
final class SettingsMenu {

  private static final int ROWS = 4;
  private static final int RESET_COLUMN = 8;

  private final PlayerSettings settings;
  private final Menus menus;
  private final Dialogs dialogs;

  SettingsMenu(PlayerSettings settings, Menus menus, Dialogs dialogs) {
    this.settings = settings;
    this.menus = menus;
    this.dialogs = dialogs;
  }

  /** Opens the list of categories and shortcuts. */
  void open(Player player) {
    var entries = new ArrayList<MenuButton>();
    for (var category : settings.categories(player)) {
      entries.add(
          MenuButton.of(
              icon(
                  category.icon(),
                  Component.text(category.label(), HouseStyle.BRAND),
                  List.of(
                      line(category.description(), NamedTextColor.GRAY),
                      line(SettingsCopy.menuOpenCategory(), NamedTextColor.YELLOW))),
              (clicker, click) -> openCategory(clicker, category, 0)));
    }
    for (var shortcut : settings.shortcuts()) {
      entries.add(
          MenuButton.of(shortcutIcon(shortcut), (clicker, click) -> run(clicker, shortcut)));
    }
    menus.open(
        player,
        new Paging(
            Component.text(SettingsCopy.menuTitle(), HouseStyle.BRAND),
            ROWS,
            entries,
            Optional.empty(),
            Map.of()),
        0);
  }

  /** Opens page {@code page} of {@code category}'s settings, after reading their values. */
  void openCategory(Player player, SettingCategory category, int page) {
    var shown = settings.in(player, category);
    var previous = player.getOpenInventory().getTopInventory();
    var _ =
        settings
            .read(player, shown)
            .whenComplete((states, failure) -> {
              if (!player.isOnline()
                  || !previous.equals(player.getOpenInventory().getTopInventory())) {
                return;
              }
              if (failure != null) {
                player.closeInventory();
                player.sendMessage(
                    HouseStyle.error(
                        PlayerSettings.LABEL, Component.text(SettingsCopy.replyFailed())));
                return;
              }
              render(player, category, page, states);
            });
  }

  private void render(
      Player player,
      SettingCategory category,
      int page,
      Map<SettingDefinition, SettingState> states) {
    var entries = new ArrayList<MenuButton>();
    var location = new CategoryPage(category, page);
    states.forEach((setting, state) -> entries.add(button(player, location, setting, state)));
    var reset =
        MenuButton.of(
            MenuButton.icon(
                Material.TNT,
                Component.text(
                    SettingsCopy.menuResetCategory(category.label()), NamedTextColor.RED),
                List.of(line(SettingsCopy.menuResetCategoryLore(), NamedTextColor.GRAY))),
            (clicker, click) -> confirmReset(clicker, category));
    menus.open(
        player,
        new Paging(
            Component.text(SettingsCopy.menuCategoryTitle(category.label()), HouseStyle.BRAND),
            ROWS,
            entries,
            Optional.of((clicker, click) -> open(clicker)),
            Map.of(RESET_COLUMN, reset)),
        page);
  }

  private MenuButton button(
      Player player, CategoryPage location, SettingDefinition setting, SettingState state) {
    var title = Component.text(setting.label(), NamedTextColor.WHITE);
    var description = line(setting.description(), NamedTextColor.GRAY);
    return switch (state) {
      case SettingState.Unavailable(var reason) ->
          MenuButton.label(
              MenuButton.icon(
                  Material.BARRIER,
                  title,
                  List.of(
                      description,
                      line(SettingsCopy.menuUnavailable(reason), NamedTextColor.RED))));
      case SettingState.Available(var value) -> {
        var next = settings.next(player, setting, value);
        yield MenuButton.of(
            valueIcon(setting, value, next),
            (clicker, click) -> clicked(clicker, new Clicked(location, setting, value), click));
      }
    };
  }

  private record CategoryPage(SettingCategory category, int index) {}

  private record Clicked(CategoryPage location, SettingDefinition setting, SettingValue value) {}

  private void clicked(Player player, Clicked clicked, ClickType click) {
    var setting = clicked.setting();
    Runnable redraw = redrawCurrentPage(player, clicked.location());
    if (click.isRightClick()) {
      settings.change(player, setting, Optional.empty(), redraw);
      return;
    }
    var next = settings.next(player, setting, clicked.value());
    if (next.isPresent()) {
      settings.change(player, setting, next, redraw);
      return;
    }
    if (!(clicked.value() instanceof SettingValue.Whole(var current))) {
      return;
    }
    var range = setting.range().orElseThrow();
    dialogs.slider(
        player,
        new DialogText(
            SettingsCopy.dialogSliderTitle(setting.label()),
            SettingsCopy.dialogSliderBody(setting.description(), range.min(), range.max()),
            SettingsCopy.dialogSave()),
        new Slider(setting.label(), range.min(), range.max(), current),
        number ->
            settings.change(
                player,
                setting,
                Optional.of(SettingValue.number(number)),
                redrawCurrentPage(player, clicked.location())));
  }

  private Runnable redrawCurrentPage(Player player, CategoryPage page) {
    var open = player.getOpenInventory().getTopInventory();
    return () -> {
      if (open.equals(player.getOpenInventory().getTopInventory())) {
        openCategory(player, page.category(), page.index());
      }
    };
  }

  private void confirmReset(Player player, SettingCategory category) {
    dialogs.confirm(
        player,
        new DialogText(
            SettingsCopy.dialogResetTitle(category.label()),
            SettingsCopy.dialogResetBody(category.label()),
            SettingsCopy.dialogResetConfirm()),
        confirmed -> resetCategory(confirmed, category),
        cancelled -> openCategory(cancelled, category, 0));
  }

  private void resetCategory(Player player, SettingCategory category) {
    var redraw = redrawCurrentPage(player, new CategoryPage(category, 0));
    settings.resetAll(
        player,
        settings.in(player, category),
        saved -> {
          player.sendMessage(
              saved
                  ? HouseStyle.success(
                      PlayerSettings.LABEL,
                      Component.text(SettingsCopy.replyCategoryReset(category.label())))
                  : HouseStyle.error(
                      PlayerSettings.LABEL,
                      Component.text(SettingsCopy.replyCategoryResetFailed(category.label()))));
          redraw.run();
        });
  }

  private static ItemStack valueIcon(
      SettingDefinition setting, SettingValue value, Optional<SettingValue> next) {
    var title = Component.text(setting.label(), NamedTextColor.WHITE);
    var lines = new ArrayList<Component>();
    lines.add(line(setting.description(), NamedTextColor.GRAY));
    lines.add(line(SettingsCopy.menuNow(setting.display(value)), NamedTextColor.AQUA));
    next.ifPresent(offered ->
        lines.add(
            line(SettingsCopy.menuClickNext(setting.display(offered)), NamedTextColor.YELLOW)));
    if (value instanceof SettingValue.Whole) {
      lines.add(line(SettingsCopy.menuClickSlider(), NamedTextColor.YELLOW));
    }
    if (!value.equals(setting.defaultValue())) {
      lines.add(
          line(
              SettingsCopy.menuRightClickReset(setting.display(setting.defaultValue())),
              NamedTextColor.DARK_GRAY));
    }
    return switch (value) {
      case SettingValue.Bool(var on) ->
          on
              ? MenuButton.glowing(Material.LIME_DYE, title, lines)
              : MenuButton.icon(Material.GRAY_DYE, title, lines);
      case SettingValue.Choice _ -> MenuButton.icon(Material.COMPARATOR, title, lines);
      case SettingValue.Whole _ -> MenuButton.icon(Material.CLOCK, title, lines);
    };
  }

  private static ItemStack shortcutIcon(SettingShortcut shortcut) {
    return icon(
        shortcut.icon(),
        Component.text(shortcut.label(), HouseStyle.BRAND),
        List.of(
            line(shortcut.description(), NamedTextColor.GRAY),
            line(SettingsCopy.menuOpenShortcut(shortcut.command()), NamedTextColor.YELLOW)));
  }

  private static void run(Player player, SettingShortcut shortcut) {
    player.closeInventory();
    player.performCommand(shortcut.command());
  }

  /** The catalog's icon key as an item; the catalog test proves every key names one. */
  static Material material(String key) {
    var material = Material.matchMaterial(key);
    if (material == null || !material.isItem()) {
      throw new IllegalArgumentException("settings catalog icon " + key + " is not an item");
    }
    return material;
  }

  private static ItemStack icon(String key, Component title, List<Component> lore) {
    return MenuButton.icon(material(key), title, lore);
  }

  private static Component line(String text, NamedTextColor color) {
    return Component.text(text, color);
  }
}
