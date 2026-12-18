package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.mojang.brigadier.Command;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import io.papermc.paper.command.brigadier.Commands;
import org.bukkit.entity.Player;

/** {@code /travelcompass}: gives back a Travel Compass the player put away. */
final class TravelCompassCommand {
  static final String NAME = "travelcompass";

  private final StarterCompass compass;

  TravelCompassCommand(StarterCompass compass) {
    this.compass = compass;
  }

  void register(CommandRegistrar commands) {
    commands.register(
        Commands.literal(NAME)
            .executes(context -> {
              if (context.getSource().getSender() instanceof Player player) {
                compass.restore(player);
              } else {
                context
                    .getSource()
                    .getSender()
                    .sendMessage(Messages.error(QolCopy.commandPlayersOnly()));
              }
              return Command.SINGLE_SUCCESS;
            })
            .build());
  }
}
