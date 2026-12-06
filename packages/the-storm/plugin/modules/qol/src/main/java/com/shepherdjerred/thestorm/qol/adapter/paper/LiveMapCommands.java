package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.context.CommandContext;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.qol.domain.LiveMapUrl;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.entity.Player;

/** {@code /livemap} (alias {@code /map}). */
final class LiveMapCommands {

  private static final String LABEL = "LiveMap";

  void register(Commands commands) {
    commands.register(
        Commands.literal("livemap").executes(LiveMapCommands::open).build(),
        "Open the live map centered on you",
        List.of("map"));
  }

  private static int open(CommandContext<CommandSourceStack> context) {
    var sender = context.getSource().getSender();
    if (sender instanceof Player player) {
      player.sendMessage(playerMessage(player.getName()));
    } else {
      sender.sendMessage(consoleMessage());
    }
    return Command.SINGLE_SUCCESS;
  }

  static Component playerMessage(String playerName) {
    var url = LiveMapUrl.followUrl(playerName);
    var link =
        Component.text(url, HouseStyle.BRAND)
            .decorate(TextDecoration.UNDERLINED)
            .clickEvent(ClickEvent.openUrl(url))
            .hoverEvent(
                HoverEvent.showText(
                    Component.text(
                        "Click to open the LiveMap following you", NamedTextColor.GRAY)));
    return HouseStyle.info(
        LABEL, Component.text("Open the live map: ", NamedTextColor.GRAY).append(link));
  }

  static Component consoleMessage() {
    return HouseStyle.info(LABEL, Component.text(LiveMapUrl.BASE_URL, HouseStyle.BRAND));
  }
}
