package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.context.CommandContext;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.qol.domain.LiveMapUrl;
import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.entity.Player;

/**
 * {@code /map} and its catalog aliases, such as {@code /livemap}: the only owner of those labels.
 */
final class LiveMapCommands {

  private static final String LABEL = QolCopy.livemapLabel();

  void register(CommandRegistrar commands) {
    commands.register(Commands.literal("map").executes(LiveMapCommands::open).build());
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
                HoverEvent.showText(Component.text(QolCopy.livemapHover(), NamedTextColor.GRAY)));
    return HouseStyle.info(
        LABEL, Component.text(QolCopy.livemapPrompt(), NamedTextColor.GRAY).append(link));
  }

  static Component consoleMessage() {
    return HouseStyle.info(LABEL, Component.text(LiveMapUrl.BASE_URL, HouseStyle.BRAND));
  }
}
