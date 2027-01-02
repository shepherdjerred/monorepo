package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** {@code /race}: the courses and their best times, and the way out of a race. */
final class RaceCommand {

  static final String NAME = "race";

  private final Races races;
  private final RaceDesk desk;
  private final RaceAccess access;

  RaceCommand(Races races, RaceDesk desk, RaceAccess access) {
    this.races = races;
    this.desk = desk;
    this.access = access;
  }

  LiteralCommandNode<CommandSourceStack> node() {
    return Commands.literal(NAME)
        .requires(source -> !(source.getExecutor() instanceof Player player) || access.has(player))
        .executes(context -> run(context, desk::open))
        .then(Commands.literal("leave").executes(context -> run(context, this::leave)))
        .build();
  }

  private static int run(CommandContext<CommandSourceStack> context, Consumer<Player> action) {
    if (context.getSource().getExecutor() instanceof Player player) {
      action.accept(player);
      return Command.SINGLE_SUCCESS;
    }
    context
        .getSource()
        .getSender()
        .sendMessage(
            HouseStyle.error(
                SkyplayCopy.raceLabel(), Component.text(SkyplayCopy.racePlayersOnly())));
    return 0;
  }

  private void leave(Player player) {
    races
        .racer(player.getUniqueId())
        .ifPresentOrElse(
            racer -> races.end(racer, SkyplayCopy.raceLeft()),
            () ->
                player.sendMessage(
                    HouseStyle.error(
                        SkyplayCopy.raceLabel(), Component.text(SkyplayCopy.raceNotRacing()))));
  }
}
