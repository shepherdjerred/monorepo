package com.shepherdjerred.thestorm.rwf.adapter.paper;

import com.shepherdjerred.thestorm.rwf.app.BotSettings;
import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;

/**
 * One immutable settings view; clicks always recheck host ownership against the current session.
 */
final class SettingsMenu implements InventoryHolder {
  static final int SIZE = 27;
  static final int AUTO = 10;
  static final int OFF = 11;
  static final int LESS = 12;
  static final int COUNT = 13;
  static final int MORE = 14;
  static final int DIFFICULTY = 15;

  private final Inventory inventory;

  record View(BotSettings options, String host, boolean editable, boolean locked) {}

  private SettingsMenu(Server server, View view) {
    var options = view.options();
    var host = view.host();
    var editable = view.editable();
    var locked = view.locked();
    inventory =
        server.createInventory(
            this, SIZE, Component.text(RwfCopy.lobbySettingsTitle(), NamedTextColor.DARK_BLUE));
    inventory.setItem(
        4,
        item(
            Material.PLAYER_HEAD,
            RwfCopy.lobbySettingsHost(host),
            editable ? RwfCopy.lobbySettingsHostYou() : RwfCopy.lobbySettingsHostOther(),
            locked ? RwfCopy.lobbySettingsApplyNext() : RwfCopy.lobbySettingsApplyThis(),
            RwfCopy.lobbySettingsAutoStart()));
    inventory.setItem(
        AUTO,
        item(Material.CLOCK, RwfCopy.lobbySettingsBotsAuto(), RwfCopy.lobbySettingsBotsAutoLore()));
    inventory.setItem(
        OFF,
        item(Material.BARRIER, RwfCopy.lobbySettingsBotsOff(), RwfCopy.lobbySettingsBotsOffLore()));
    inventory.setItem(
        LESS,
        item(
            Material.REDSTONE,
            RwfCopy.lobbySettingsFewerBots(),
            RwfCopy.lobbySettingsFewerBotsLore()));
    inventory.setItem(
        COUNT,
        item(
            Material.IRON_HELMET,
            RwfCopy.lobbySettingsPopulation(options.populationLabel()),
            RwfCopy.lobbySettingsPopulationLore()));
    inventory.setItem(
        MORE,
        item(
            Material.EMERALD,
            RwfCopy.lobbySettingsMoreBots(),
            RwfCopy.lobbySettingsMoreBotsLore()));
    inventory.setItem(
        DIFFICULTY,
        item(
            Material.IRON_SWORD,
            RwfCopy.lobbySettingsDifficulty(options.difficulty().displayName()),
            RwfCopy.lobbySettingsDifficultyLoreCycle(),
            RwfCopy.lobbySettingsDifficultyLorePersonalities()));
    if (locked) {
      inventory.setItem(
          22,
          item(
              Material.PAPER,
              RwfCopy.lobbySettingsNextRoundTitle(),
              RwfCopy.lobbySettingsNextRoundLore()));
    }
  }

  static void open(Server server, Player player, View view) {
    player.openInventory(new SettingsMenu(server, view).inventory);
  }

  private static ItemStack item(Material material, String title, String... lore) {
    var stack = ItemStack.of(material);
    stack.editMeta(meta -> {
      meta.displayName(
          Component.text(title, NamedTextColor.GOLD).decoration(TextDecoration.ITALIC, false));
      meta.lore(
          List.of(lore).stream()
              .map(line ->
                  Component.text(line, NamedTextColor.GRAY)
                      .decoration(TextDecoration.ITALIC, false))
              .map(Component.class::cast)
              .toList());
    });
    return stack;
  }

  @Override
  public Inventory getInventory() {
    return inventory;
  }
}
