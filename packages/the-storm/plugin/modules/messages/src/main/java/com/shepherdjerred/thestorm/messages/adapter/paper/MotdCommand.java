package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import net.kyori.adventure.text.Component;

/** {@code /motd}: shows the join message of the day on demand. */
public final class MotdCommand {

  private final List<Component> lines;

  public MotdCommand(List<Component> lines) {
    this.lines = List.copyOf(lines);
  }

  /** Registers {@code /motd}. */
  public void register(Commands registrar) {
    registrar.register(node(), MessagesCopy.commandMotdDescription());
  }

  /** The command node for testing and registration. */
  public LiteralCommandNode<CommandSourceStack> node() {
    return Commands.literal("motd")
        .executes(context -> {
          var sender = context.getSource().getSender();
          lines.forEach(sender::sendMessage);
          return Command.SINGLE_SUCCESS;
        })
        .build();
  }
}
