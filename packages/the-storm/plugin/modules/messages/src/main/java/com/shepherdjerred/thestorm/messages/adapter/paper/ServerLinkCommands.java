package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.config.MessagesConfig;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;

/**
 * Registers {@code /links} and each configured link command (such as {@code /website}, {@code
 * /wiki}) directly from {@code messages.yml}'s {@code serverLinks}.
 */
public final class ServerLinkCommands {

  private final List<MessagesConfig.ServerLink> links;

  public ServerLinkCommands(List<MessagesConfig.ServerLink> links) {
    this.links = List.copyOf(links);
  }

  /**
   * Registers {@code /links} and each catalog command a link names. A configured command without a
   * catalog entry fails startup.
   */
  public void register(CommandRegistrar registrar) {
    registrar.register(linksNode());
    for (var link : links) {
      var plainLabel = plainLabel(link);
      for (var command : link.commands()) {
        registrar.register(singleNode(command, plainLabel, link.url()));
      }
    }
  }

  /** Builds {@code /links} for testing and registration. */
  public LiteralCommandNode<CommandSourceStack> linksNode() {
    var rendered = renderAll();
    return Commands.literal("links")
        .executes(context -> {
          var sender = context.getSource().getSender();
          rendered.forEach(sender::sendMessage);
          return Command.SINGLE_SUCCESS;
        })
        .build();
  }

  /** Builds one individual link command node for testing and registration. */
  public LiteralCommandNode<CommandSourceStack> singleNode(
      String command, String label, String url) {
    var line = HouseStyle.info(label, clickableUrl(label, url));
    return Commands.literal(command)
        .executes(context -> {
          context.getSource().getSender().sendMessage(line);
          return Command.SINGLE_SUCCESS;
        })
        .build();
  }

  private List<Component> renderAll() {
    if (links.isEmpty()) {
      return List.of(
          HouseStyle.info(MessagesCopy.labelLinks(), Component.text(MessagesCopy.linksNone())));
    }
    return links.stream()
        .map(link -> {
          var label = plainLabel(link);
          return HouseStyle.info(
              MessagesCopy.labelLinks(),
              Component.text(MessagesCopy.linksEntryPrefix(label), NamedTextColor.GRAY)
                  .append(clickableUrl(label, link.url())));
        })
        .toList();
  }

  static String plainLabel(MessagesConfig.ServerLink link) {
    return PlainTextComponentSerializer.plainText()
        .serialize(MiniText.parse(link.label(), "serverLinks.label"));
  }

  static Component clickableUrl(String label, String url) {
    return Component.text(url, HouseStyle.BRAND)
        .decorate(TextDecoration.UNDERLINED)
        .clickEvent(ClickEvent.openUrl(url))
        .hoverEvent(
            HoverEvent.showText(
                Component.text(MessagesCopy.linksOpenHover(label), NamedTextColor.GRAY)));
  }
}
