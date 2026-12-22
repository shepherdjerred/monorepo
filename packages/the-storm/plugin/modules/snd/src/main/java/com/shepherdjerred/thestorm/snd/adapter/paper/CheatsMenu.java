package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.BotCheats;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import java.util.List;
import java.util.Optional;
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
 * The host's bot cheats: one toggle per cheat, each independent. Like {@link SettingsMenu}, a view
 * is immutable and every click rechecks host ownership against the current session.
 */
final class CheatsMenu implements InventoryHolder {
  static final int SIZE = 27;
  static final int BACK = 22;

  private final Inventory inventory;

  record View(BotCheats cheats, boolean editable, boolean locked) {}

  private CheatsMenu(Server server, View view) {
    inventory =
        server.createInventory(
            this, SIZE, Component.text(SndCopy.lobbyCheatsTitle(), NamedTextColor.DARK_RED));
    inventory.setItem(
        4,
        item(
            Material.BOOK,
            SndCopy.lobbyCheatsTitle(),
            SndCopy.lobbyCheatsLoreTeams(),
            SndCopy.lobbyCheatsLoreAllTeams(),
            view.editable() ? SndCopy.lobbyCheatsLoreEditable() : SndCopy.lobbyCheatsLoreHostOnly(),
            view.locked() ? SndCopy.lobbySettingsApplyNext() : SndCopy.lobbySettingsApplyThis()));
    for (var cheat : BotCheats.Cheat.values()) {
      var on = view.cheats().on(cheat);
      inventory.setItem(
          slot(cheat),
          item(
              on ? Material.LIME_DYE : Material.GRAY_DYE,
              SndCopy.lobbyCheatsToggle(
                  cheat.displayName(),
                  on ? SndCopy.lobbyCheatsStateOn() : SndCopy.lobbyCheatsStateOff()),
              BotCopy.describe(cheat),
              view.editable()
                  ? (on ? SndCopy.lobbyCheatsClickOff() : SndCopy.lobbyCheatsClickOn())
                  : SndCopy.lobbyCheatsHostOnly()));
    }
    inventory.setItem(
        BACK, item(Material.ARROW, SndCopy.lobbyCheatsBack(), SndCopy.lobbyCheatsBackLore()));
  }

  static void open(Server server, Player player, View view) {
    player.openInventory(new CheatsMenu(server, view).inventory);
  }

  /** The toggle slot of {@code cheat}. */
  static int slot(BotCheats.Cheat cheat) {
    return switch (cheat) {
      case SUPERHUMAN_REFLEXES -> 10;
      case WALLHACKS -> 12;
      case STAT_BUFFS -> 14;
      case NO_HUMAN_HELPERS -> 16;
    };
  }

  /** The cheat a click on {@code slot} toggles, if any. */
  static Optional<BotCheats.Cheat> cheatAt(int slot) {
    for (var cheat : BotCheats.Cheat.values()) {
      if (slot(cheat) == slot) return Optional.of(cheat);
    }
    return Optional.empty();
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
