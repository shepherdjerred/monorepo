package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.BotSettings;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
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
  static final int CHEATS = 16;

  private final Inventory inventory;

  /**
   * One menu's contents.
   *
   * @param options the host's selected settings
   * @param host the host's name
   * @param editable whether the viewer is the host
   * @param locked whether the round's settings are frozen, so changes apply next round
   * @param cheats whether bot cheats are offered (their flag is on)
   */
  record View(BotSettings options, String host, boolean editable, boolean locked, boolean cheats) {}

  private SettingsMenu(Server server, View view) {
    var options = view.options();
    var host = view.host();
    var editable = view.editable();
    var locked = view.locked();
    inventory =
        server.createInventory(
            this, SIZE, Component.text(SndCopy.lobbySettingsTitle(), NamedTextColor.DARK_BLUE));
    inventory.setItem(
        4,
        item(
            Material.PLAYER_HEAD,
            SndCopy.lobbySettingsHost(host),
            editable ? SndCopy.lobbySettingsHostYou() : SndCopy.lobbySettingsHostOther(),
            locked ? SndCopy.lobbySettingsApplyNext() : SndCopy.lobbySettingsApplyThis(),
            SndCopy.lobbySettingsAutoStart()));
    inventory.setItem(
        AUTO,
        item(Material.CLOCK, SndCopy.lobbySettingsBotsAuto(), SndCopy.lobbySettingsBotsAutoLore()));
    inventory.setItem(
        OFF,
        item(Material.BARRIER, SndCopy.lobbySettingsBotsOff(), SndCopy.lobbySettingsBotsOffLore()));
    inventory.setItem(
        LESS,
        item(
            Material.REDSTONE,
            SndCopy.lobbySettingsFewerBots(),
            SndCopy.lobbySettingsFewerBotsLore()));
    inventory.setItem(
        COUNT,
        item(
            Material.IRON_HELMET,
            SndCopy.lobbySettingsPopulation(options.populationLabel()),
            SndCopy.lobbySettingsPopulationLore()));
    inventory.setItem(
        MORE,
        item(
            Material.EMERALD,
            SndCopy.lobbySettingsMoreBots(),
            SndCopy.lobbySettingsMoreBotsLore()));
    inventory.setItem(
        DIFFICULTY,
        item(
            Material.IRON_SWORD,
            SndCopy.lobbySettingsDifficulty(options.difficulty().displayName()),
            BotCopy.describe(options.difficulty()),
            SndCopy.lobbySettingsDifficultyLoreCycle(BotCopy.difficultyCycle()),
            SndCopy.lobbySettingsDifficultyLorePersonalities()));
    if (view.cheats()) {
      inventory.setItem(
          CHEATS,
          item(
              Material.ENDER_EYE,
              SndCopy.lobbySettingsBotCheats(BotCopy.cheatList(options.cheats())),
              SndCopy.lobbySettingsBotCheatsLoreTeams(),
              SndCopy.lobbySettingsBotCheatsLoreChoose()));
    }
    if (locked) {
      inventory.setItem(
          22,
          item(
              Material.PAPER,
              SndCopy.lobbySettingsNextRoundTitle(),
              SndCopy.lobbySettingsNextRoundLore()));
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
