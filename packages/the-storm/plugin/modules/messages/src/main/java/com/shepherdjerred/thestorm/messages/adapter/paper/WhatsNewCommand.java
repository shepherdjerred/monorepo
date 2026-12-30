package com.shepherdjerred.thestorm.messages.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import com.shepherdjerred.thestorm.messages.domain.ReleaseFeed;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.command.CommandSender;

/** {@code /whatsnew} ({@code /updates}, {@code /changelog}): browse recent Storm releases. */
public final class WhatsNewCommand {

  private static final int LIST_LIMIT = 8;

  private final ReleaseFeed feed;

  public WhatsNewCommand(ReleaseFeed feed) {
    this.feed = feed;
  }

  public void register(CommandRegistrar registrar) {
    registrar.register(node());
  }

  public LiteralCommandNode<CommandSourceStack> node() {
    return Commands.literal("whatsnew")
        .executes(context -> {
          showLatest(context.getSource().getSender());
          return Command.SINGLE_SUCCESS;
        })
        .then(
            Commands.literal("list")
                .executes(context -> {
                  showList(context.getSource().getSender());
                  return Command.SINGLE_SUCCESS;
                }))
        .then(
            Commands.argument("id", word())
                .suggests((context, builder) -> {
                  for (var release : feed.recent(LIST_LIMIT)) {
                    builder.suggest(release.id());
                  }
                  return builder.buildFuture();
                })
                .executes(context -> {
                  showById(context.getSource().getSender(), getString(context, "id"));
                  return Command.SINGLE_SUCCESS;
                }))
        .build();
  }

  private void showLatest(CommandSender sender) {
    var latest = feed.latest();
    if (latest.isEmpty()) {
      sender.sendMessage(
          HouseStyle.info(MessagesCopy.labelUpdate(), Component.text(MessagesCopy.updatesEmpty())));
      return;
    }
    renderRelease(sender, latest.orElseThrow());
  }

  private void showById(CommandSender sender, String id) {
    var match = feed.find(id);
    if (match.isEmpty()) {
      sender.sendMessage(
          HouseStyle.error(
              MessagesCopy.labelUpdate(), Component.text(MessagesCopy.updatesNotFound(id))));
      return;
    }
    renderRelease(sender, match.orElseThrow());
  }

  private void showList(CommandSender sender) {
    var recent = feed.recent(LIST_LIMIT);
    if (recent.isEmpty()) {
      sender.sendMessage(
          HouseStyle.info(MessagesCopy.labelUpdate(), Component.text(MessagesCopy.updatesEmpty())));
      return;
    }
    sender.sendMessage(
        HouseStyle.info(
            MessagesCopy.labelUpdate(), Component.text(MessagesCopy.updatesListHeader())));
    for (var release : recent) {
      var entry =
          Component.text(release.id(), HouseStyle.BRAND)
              .append(Component.text(" — " + release.headline(), NamedTextColor.GRAY))
              .clickEvent(ClickEvent.runCommand("/whatsnew " + release.id()))
              .hoverEvent(
                  HoverEvent.showText(
                      Component.text(
                          MessagesCopy.updatesOpenHover(release.id()), NamedTextColor.GRAY)));
      sender.sendMessage(entry);
    }
  }

  private void renderRelease(CommandSender sender, ReleaseFeed.Release release) {
    sender.sendMessage(
        HouseStyle.info(
            MessagesCopy.labelUpdate(),
            Component.text(
                release.headline() + " (" + release.date() + ")", NamedTextColor.WHITE)));
    for (var section : release.sections()) {
      sender.sendMessage(Component.text(section.title(), HouseStyle.BRAND, TextDecoration.BOLD));
      for (var bullet : section.bullets()) {
        sender.sendMessage(Component.text(" - " + bullet.text(), NamedTextColor.GRAY));
      }
    }
    var webLink =
        Component.text(MessagesCopy.updatesFullNotes(), HouseStyle.BRAND, TextDecoration.UNDERLINED)
            .clickEvent(ClickEvent.openUrl(release.url()))
            .hoverEvent(HoverEvent.showText(Component.text(release.url(), NamedTextColor.GRAY)));
    var olderButton =
        Component.text(MessagesCopy.updatesOlderButton(), NamedTextColor.GRAY)
            .clickEvent(ClickEvent.runCommand("/whatsnew list"))
            .hoverEvent(
                HoverEvent.showText(
                    Component.text(MessagesCopy.updatesOlderHover(), NamedTextColor.GRAY)));
    sender.sendMessage(webLink.append(Component.text("  ")).append(olderButton));
  }
}
