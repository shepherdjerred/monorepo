package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.mojang.brigadier.Command;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import io.papermc.paper.command.brigadier.Commands;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.Server;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * Replaces vanilla {@code /list} so visible players include the virtually present host without
 * revealing vanished staff or Citizens NPCs.
 */
public final class ListCommand {

  private final Server server;
  private final HostPresence hostPresence;

  public ListCommand(Server server, HostPresence hostPresence) {
    this.server = server;
    this.hostPresence = hostPresence;
  }

  /** Registers {@code /list} and its common aliases. */
  public void register(Commands commands) {
    commands.register(
        Commands.literal("list")
            .executes(context -> {
              show(context.getSource().getSender());
              return Command.SINGLE_SUCCESS;
            })
            .build(),
        "Show online players",
        java.util.List.of("who", "online", "players"));
  }

  void show(CommandSender sender) {
    var names = visibleNames(sender);
    var summary =
        "There are "
            + names.size()
            + " of a max of "
            + server.getMaxPlayers()
            + " players online: "
            + String.join(", ", names);
    sender.sendMessage(
        sender instanceof Player
            ? HouseStyle.info("Players", Component.text(summary))
            : Component.text(summary));
  }

  java.util.List<String> visibleNames(CommandSender viewer) {
    var seen = new HashSet<UUID>();
    var names = new ArrayList<String>();
    var viewerPlayer = viewer instanceof Player player ? player : null;
    for (var online : server.getOnlinePlayers()) {
      if (!Humans.isHuman(online)) continue;
      var visible =
          viewerPlayer != null
              ? PlayerVisibility.visibleTo(viewerPlayer, online)
              : !PlayerVisibility.hidden(online);
      if (!visible) continue;
      if (seen.add(online.getUniqueId())) {
        names.add(online.getName());
      }
    }
    hostPresence
        .active()
        .ifPresent(host -> {
          if (seen.add(host.uuid())) {
            names.add(host.name());
          }
        });
    names.sort(Comparator.comparing(String::toString, String.CASE_INSENSITIVE_ORDER));
    return java.util.List.copyOf(names);
  }
}
