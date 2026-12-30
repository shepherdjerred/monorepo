package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import com.shepherdjerred.thestorm.messages.domain.ReleaseFeed;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import java.util.Optional;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;

/** {@code /motd}: shows the join message of the day on demand. */
public final class MotdCommand {

  private final List<Component> lines;
  private final SeasonalPresence presence;
  private final Supplier<Optional<ReleaseFeed.Release>> latestRelease;

  public MotdCommand(List<Component> lines, SeasonalPresence presence) {
    this(lines, presence, Optional::empty);
  }

  public MotdCommand(
      List<Component> lines,
      SeasonalPresence presence,
      Supplier<Optional<ReleaseFeed.Release>> latestRelease) {
    this.lines = List.copyOf(lines);
    this.presence = presence;
    this.latestRelease = latestRelease;
  }

  /** Registers {@code /motd}. */
  public void register(CommandRegistrar registrar) {
    registrar.register(node());
  }

  /** The command node for testing and registration. */
  public LiteralCommandNode<CommandSourceStack> node() {
    return Commands.literal("motd")
        .executes(context -> {
          var sender = context.getSource().getSender();
          lines.forEach(sender::sendMessage);
          presence.current().map(SeasonalPresence.Lines::joinBanner).ifPresent(sender::sendMessage);
          latestRelease
              .get()
              .ifPresent(release ->
                  sender.sendMessage(
                      HouseStyle.info(
                          MessagesCopy.labelUpdate(),
                          Component.text(
                                  MessagesCopy.updatesMotdLatest(
                                      release.date().toString(), release.headline()),
                                  HouseStyle.BRAND)
                              .clickEvent(ClickEvent.runCommand("/whatsnew"))
                              .hoverEvent(
                                  HoverEvent.showText(
                                      Component.text(
                                          MessagesCopy.updatesJoinHover(),
                                          NamedTextColor.GRAY))))));
          return Command.SINGLE_SUCCESS;
        })
        .build();
  }
}
