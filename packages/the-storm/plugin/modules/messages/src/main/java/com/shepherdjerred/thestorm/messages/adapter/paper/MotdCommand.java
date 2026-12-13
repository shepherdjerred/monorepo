package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import net.kyori.adventure.text.Component;

/** {@code /motd}: shows the join message of the day on demand. */
public final class MotdCommand {

  private final List<Component> lines;
  private final SeasonalPresence presence;

  public MotdCommand(List<Component> lines, SeasonalPresence presence) {
    this.lines = List.copyOf(lines);
    this.presence = presence;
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
          return Command.SINGLE_SUCCESS;
        })
        .build();
  }
}
