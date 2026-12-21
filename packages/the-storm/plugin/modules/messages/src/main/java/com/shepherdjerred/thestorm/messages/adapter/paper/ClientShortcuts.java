package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.mojang.brigadier.Command;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** The shipped datapack's actions dispatch the normal commands as the clicking player. */
public final class ClientShortcuts {

  private static final List<String> COMMANDS =
      List.of("settings", "help", "worlds", "quests", "skills");

  private final ModuleContext context;
  private final ManagedGameplay gameplay;

  public ClientShortcuts(ModuleContext context) {
    this.context = context;
    this.gameplay = context.services().require(ManagedGameplay.class);
  }

  public void register(CommandRegistrar registrar) {
    var open = Commands.literal("open");
    for (var command : COMMANDS) {
      open.then(
          Commands.literal(command)
              .executes(request -> {
                if (request.getSource().getSender() instanceof Player player) {
                  dispatch(player, command);
                }
                return Command.SINGLE_SUCCESS;
              }));
    }
    registrar.register(
        Commands.literal("shortcuts")
            .requires(source -> source.getSender() instanceof Player)
            .then(open)
            .build());
  }

  private void dispatch(Player player, String command) {
    var _ =
        gameplay
            .clientSurfaces(player.getUniqueId())
            .handleAsync(
                (allowed, failure) -> {
                  if (failure != null) {
                    context.logger().error("Could not evaluate client shortcuts", failure);
                  }
                  if (player.isOnline()) {
                    run(player, command, Boolean.TRUE.equals(allowed));
                  }
                  return null;
                },
                context.scheduler().mainThread());
  }

  private static void run(Player player, String command, boolean allowed) {
    if (allowed) {
      player.performCommand(command);
    } else {
      player.sendMessage(
          HouseStyle.info(
              MessagesCopy.labelTheStorm(),
              Component.text(MessagesCopy.clientShortcutsDisabled())));
    }
  }
}
