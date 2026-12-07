package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.config.MessagesConfig;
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
 * /wiki}, {@code /map}) directly from {@code messages.yml}'s {@code serverLinks}.
 */
public final class ServerLinkCommands {

  private final List<MessagesConfig.ServerLink> links;

  public ServerLinkCommands(List<MessagesConfig.ServerLink> links) {
    this.links = List.copyOf(links);
  }

  /** Registers {@code /links} and every link entry that declares command labels. */
  public void register(Commands registrar) {
    registrar.register(linksNode(), "Show official server links");
    for (var link : links) {
      if (link.commands().isEmpty()) {
        continue;
      }
      var primary = link.commands().getFirst();
      var aliases = link.commands().subList(1, link.commands().size());
      var plainLabel = plainLabel(link);
      registrar.register(
          singleNode(primary, plainLabel, link.url()),
          "Open The Storm " + plainLabel + " link",
          aliases);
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
      return List.of(HouseStyle.info("Links", Component.text("No server links configured.")));
    }
    return links.stream()
        .map(link -> {
          var label = plainLabel(link);
          return HouseStyle.info(
              "Links",
              Component.text(label + ": ", NamedTextColor.GRAY)
                  .append(clickableUrl(label, link.url())));
        })
        .toList();
  }

  private static String plainLabel(MessagesConfig.ServerLink link) {
    return PlainTextComponentSerializer.plainText()
        .serialize(MiniText.parse(link.label(), "serverLinks.label"));
  }

  private static Component clickableUrl(String label, String url) {
    return Component.text(url, HouseStyle.BRAND)
        .decorate(TextDecoration.UNDERLINED)
        .clickEvent(ClickEvent.openUrl(url))
        .hoverEvent(HoverEvent.showText(Component.text("Open " + label, NamedTextColor.GRAY)));
  }
}
