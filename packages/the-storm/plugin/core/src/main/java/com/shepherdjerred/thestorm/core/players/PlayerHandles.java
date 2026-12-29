package com.shepherdjerred.thestorm.core.players;

import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.argument.resolvers.selector.PlayerSelectorArgumentResolver;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Stream;
import org.bukkit.OfflinePlayer;
import org.bukkit.Server;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/** Account names, UUIDs and nicknames as command targets. */
public final class PlayerHandles {

  private PlayerHandles() {}

  /** Preserve Paper's selector and UUID handling, including its error for an unknown target. */
  public static List<Player> resolve(CommandContext<CommandSourceStack> context, String argument)
      throws CommandSyntaxException {
    var source = context.getSource();
    var resolver = context.getArgument(argument, PlayerSelectorArgumentResolver.class);
    try {
      return resolver.resolve(source);
    } catch (CommandSyntaxException unknown) {
      var input =
          context.getNodes().stream()
              .filter(node -> node.getNode().getName().equals(argument))
              .map(node -> node.getRange().get(context.getInput()))
              .findFirst()
              .orElseThrow();
      var sender = source.getSender();
      var target =
          online(sender.getServer(), input)
              .filter(player -> PlayerVisibility.visibleTo(sender, player));
      if (target.isEmpty()) throw unknown;
      return List.of(target.orElseThrow());
    }
  }

  /** All online targets a viewer can see, including the viewer for commands that allow self. */
  public static Stream<String> visibleNames(CommandSender viewer) {
    return viewer.getServer().getOnlinePlayers().stream()
        .filter(player -> PlayerVisibility.visibleTo(viewer, player))
        .flatMap(player -> names(player).stream());
  }

  /** Account name and distinct, currently displayed nickname for a visible command target. */
  public static List<String> names(Player player) {
    var account = player.getName();
    var nicknames = player.getServer().getServicesManager().load(Nicknames.class);
    if (nicknames == null) return List.of(account);
    var display = nicknames.display(player.getUniqueId(), account);
    // During a join, chat may still be clearing a nickname that is now an account name.
    if (account.equalsIgnoreCase(display) || player.getServer().getPlayerExact(display) != null) {
      return List.of(account);
    }
    return List.of(account, display);
  }

  /** For commands limited to online players, cached accounts and stored nickname owners. */
  public static Optional<UUID> cachedId(Server server, String token) {
    var id = PlayerIdText.parse(token);
    if (id.isPresent()) {
      return id.filter(uuid -> server.getPlayer(uuid) != null);
    }
    return Optional.ofNullable(server.getPlayerExact(token))
        .map(Player::getUniqueId)
        .or(() ->
            Optional.ofNullable(server.getOfflinePlayerIfCached(token))
                .map(OfflinePlayer::getUniqueId))
        .or(() ->
            Optional.ofNullable(server.getServicesManager().load(Nicknames.class))
                .flatMap(names -> names.named(token)));
  }

  /**
   * The online player {@code token} names. An exact account name wins. A nickname resolves only
   * when that player is online; an offline nickname is empty, the same as an unknown name.
   */
  public static Optional<Player> online(
      Server server, Optional<Nicknames> nicknames, String token) {
    var exact = server.getPlayerExact(token);
    if (exact != null) {
      return Optional.of(exact);
    }
    var id = PlayerIdText.parse(token).or(() -> nicknames.flatMap(known -> known.named(token)));
    if (id.isEmpty()) {
      return Optional.empty();
    }
    var player = server.getPlayer(id.orElseThrow());
    if (player == null || !player.isOnline()) {
      return Optional.empty();
    }
    return Optional.of(player);
  }

  /** As {@link #online(Server, Optional, String)}, reading nicknames from the server's services. */
  public static Optional<Player> online(Server server, String token) {
    return online(
        server, Optional.ofNullable(server.getServicesManager().load(Nicknames.class)), token);
  }
}
