package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.PlayerNameSuggestions;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.essentials.app.PlayerDirectory;
import com.shepherdjerred.thestorm.essentials.app.store.HomeStore;
import com.shepherdjerred.thestorm.essentials.app.store.PlayerStore.KnownPlayer;
import com.shepherdjerred.thestorm.essentials.domain.home.Home;
import com.shepherdjerred.thestorm.essentials.domain.home.HomeError;
import com.shepherdjerred.thestorm.essentials.domain.home.HomeRules;
import com.shepherdjerred.thestorm.essentials.domain.place.PlaceName;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import org.bukkit.entity.Player;

/**
 * Homes shared with friends: {@code /home share <name> on|off}, {@code /homes <player>} and {@code
 * /home <player> <name>}. A visitor must be a friend of the owner and the home must be shared, both
 * when the command runs and again as the teleport proceeds (see {@link HomeVisit}). The owner is
 * looked up in the {@link PlayerDirectory}, so they may be offline. The friends module can be
 * switched off, in which case no home can be visited.
 */
final class SharedHomes {

  private static final String PLAYER = "player";

  private final PaperRuntime runtime;
  private final TeleportFlow flow;
  private final HomeStore homes;
  private final PlayerDirectory players;
  private final Services services;

  /** What the commands read and who they ask. */
  record Scope(HomeStore homes, PlayerDirectory players, Services services) {}

  SharedHomes(PaperRuntime runtime, TeleportFlow flow, Scope scope) {
    this.runtime = runtime;
    this.flow = flow;
    this.homes = scope.homes();
    this.players = scope.players();
    this.services = scope.services();
  }

  /** {@code share <name> on|off}, to attach under {@code /home}. */
  LiteralArgumentBuilder<CommandSourceStack> shareCommand() {
    return literal("share")
        .then(
            argument("name", word())
                .suggests(ownHomeNames())
                .executes(context ->
                    Cmd.asPlayer(
                        context,
                        player ->
                            Say.error(
                                player,
                                Say.HOMES,
                                "Use /home share <name> on or /home share <name> off.")))
                .then(literal("on").executes(context -> share(context, true)))
                .then(literal("off").executes(context -> share(context, false))));
  }

  /** {@code <player> <home>}, to attach under {@code /home}; the player is its parent node. */
  RequiredArgumentBuilder<CommandSourceStack, String> visitCommand() {
    return argument("home", word())
        .suggests(sharedHomeNames())
        .executes(context ->
            Cmd.asPlayer(
                context,
                player -> visit(player, Cmd.string(context, "name"), Cmd.string(context, "home"))));
  }

  /** {@code <player>}, to attach under {@code /homes}. */
  RequiredArgumentBuilder<CommandSourceStack, String> listCommand() {
    return argument(PLAYER, word())
        .suggests(friendNames())
        .executes(
            context -> Cmd.asPlayer(context, player -> list(player, Cmd.string(context, PLAYER))));
  }

  /** Suggests the player's own homes, then their friends. */
  SuggestionProvider<CommandSourceStack> ownHomesAndFriends() {
    return (context, builder) -> {
      if (!(context.getSource().getSender() instanceof Player player)) {
        return builder.buildFuture();
      }
      Cmd.addMatching(builder, friendNamesFor(player, builder.getRemaining()));
      return homes
          .homes(player.getUniqueId())
          .thenApply(own -> {
            Cmd.addMatching(builder, own.stream().map(home -> home.name().value()).toList());
            return builder.build();
          });
    };
  }

  private SuggestionProvider<CommandSourceStack> ownHomeNames() {
    return (context, builder) -> {
      if (!(context.getSource().getSender() instanceof Player player)) {
        return builder.buildFuture();
      }
      return homes
          .homes(player.getUniqueId())
          .thenApply(own -> {
            Cmd.addMatching(
                builder,
                own.stream()
                    .map(home -> home.name())
                    .filter(HomeRules::shareable)
                    .map(PlaceName::value)
                    .toList());
            return builder.build();
          });
    };
  }

  private SuggestionProvider<CommandSourceStack> friendNames() {
    return (context, builder) -> {
      if (context.getSource().getSender() instanceof Player player) {
        Cmd.addMatching(builder, friendNamesFor(player, builder.getRemaining()));
      }
      return builder.buildFuture();
    };
  }

  private SuggestionProvider<CommandSourceStack> sharedHomeNames() {
    return (context, builder) -> {
      var owner = players.find(Cmd.string(context, "name"));
      if (!(context.getSource().getSender() instanceof Player player)
          || owner.isEmpty()
          || !friends()
              .map(port -> port.areFriends(player.getUniqueId(), owner.orElseThrow().uuid()))
              .orElse(false)) {
        return builder.buildFuture();
      }
      return homes
          .sharedHomes(owner.orElseThrow().uuid())
          .thenApply(shared -> {
            Cmd.addMatching(builder, shared.stream().map(home -> home.name().value()).toList());
            return builder.build();
          });
    };
  }

  /** The viewer's friends, online or off, that start with {@code typed}. */
  private List<String> friendNamesFor(Player viewer, String typed) {
    var port = friends();
    if (port.isEmpty()) {
      return List.of();
    }
    var friendIds = port.orElseThrow().friendsOf(viewer.getUniqueId());
    return new PlayerNameSuggestions(runtime.server(), port)
        .names(viewer, typed, PlayerNameSuggestions.Scope.ONLINE_AND_OFFLINE_FRIENDS).stream()
            .filter(name ->
                players.find(name).map(KnownPlayer::uuid).filter(friendIds::contains).isPresent())
            .toList();
  }

  private Optional<Friends> friends() {
    return services.find(Friends.class);
  }

  private int share(CommandContext<CommandSourceStack> context, boolean on) {
    return Cmd.asPlayer(
        context,
        player -> withName(player, Cmd.string(context, "name"), name -> share(player, name, on)));
  }

  private static void withName(Player player, String input, Consumer<PlaceName> action) {
    switch (PlaceName.parse(input)) {
      case Result.Ok<PlaceName, String>(var name) -> action.accept(name);
      case Result.Err<PlaceName, String>(var error) -> Say.error(player, Say.HOMES, error);
    }
  }

  private void share(Player player, PlaceName name, boolean on) {
    if (!HomeRules.shareable(name)) {
      Say.error(player, Say.HOMES, "Your bed can't be shared.");
      return;
    }
    runtime.onMainCommand(
        homes.share(player.getUniqueId(), name, on),
        "sharing a home",
        player,
        changed -> {
          if (!changed) {
            Say.error(player, Say.HOMES, "You have no home called " + name + ".");
          } else if (on) {
            Say.success(
                player,
                Say.HOMES,
                "Shared home "
                    + name
                    + ". Friends can visit it with /home "
                    + player.getName()
                    + " "
                    + name
                    + ".");
          } else {
            Say.success(player, Say.HOMES, "Home " + name + " is no longer shared.");
          }
        });
  }

  private void list(Player viewer, String ownerName) {
    var owner = friendOwner(viewer, ownerName, "Use /homes to list your own homes.");
    if (owner.isEmpty()) {
      return;
    }
    var friend = owner.orElseThrow();
    runtime.onMainCommand(
        homes.sharedHomes(friend.uuid()),
        "listing shared homes",
        viewer,
        shared -> {
          if (!viewer.isOnline()) {
            return;
          }
          if (!stillFriends(viewer.getUniqueId(), friend.uuid()) || shared.isEmpty()) {
            Say.info(viewer, Say.HOMES, friend.name() + " has no homes shared with you.");
            return;
          }
          var names = shared.stream().map(home -> home.name().value()).toList();
          Say.info(
              viewer,
              Say.HOMES,
              friend.name()
                  + "'s shared homes: "
                  + String.join(", ", names)
                  + ". Visit one with /home "
                  + friend.name()
                  + " <name>.");
        });
  }

  private void visit(Player visitor, String ownerName, String input) {
    withName(visitor, input, name -> visit(visitor, ownerName, name));
  }

  private void visit(Player visitor, String ownerName, PlaceName name) {
    var owner = friendOwner(visitor, ownerName, "Use /home <name> to go to your own homes.");
    if (owner.isEmpty()) {
      return;
    }
    var friend = owner.orElseThrow();
    runtime.onMainCommand(
        homes.sharedHomes(friend.uuid()),
        "loading shared homes",
        visitor,
        shared -> {
          if (!visitor.isOnline()) {
            return;
          }
          if (!stillFriends(visitor.getUniqueId(), friend.uuid())) {
            Say.error(visitor, Say.HOMES, "You are not friends with " + friend.name() + ".");
            return;
          }
          switch (HomeRules.resolveShared(shared, name)) {
            case Result.Ok<Home, HomeError>(var home) -> go(visitor, friend, home);
            case Result.Err<Home, HomeError>(var error) ->
                Say.error(visitor, Say.HOMES, describe(friend.name(), error));
          }
        });
  }

  private void go(Player visitor, KnownPlayer owner, Home home) {
    var location = Positions.toLocation(runtime.server(), home.position());
    if (location.isEmpty()) {
      Say.error(visitor, Say.TELEPORT, "The world " + home.position().world() + " is not loaded.");
      return;
    }
    var visit =
        new HomeVisit(
            () -> stillFriends(visitor.getUniqueId(), owner.uuid()),
            () -> homes.sharedHomes(owner.uuid()).thenApply(shared -> shared.contains(home)));
    flow.start(
        Ticket.visiting(
            visitor,
            Destination.fixed(location.orElseThrow(), owner.name() + "'s home " + home.name()),
            visit));
  }

  /**
   * The friend named {@code ownerName}, or empty after telling {@code viewer} why not: friends are
   * off, no such player, themselves, or not a friend. Never says whether a stranger has homes.
   */
  private Optional<KnownPlayer> friendOwner(Player viewer, String ownerName, String yourself) {
    if (friends().isEmpty()) {
      Say.error(viewer, Say.HOMES, "Friends are switched off, so shared homes can't be visited.");
      return Optional.empty();
    }
    var found = players.find(ownerName);
    if (found.isEmpty()) {
      Say.error(viewer, Say.HOMES, "No player called " + ownerName + " has joined.");
      return Optional.empty();
    }
    var owner = found.orElseThrow();
    if (owner.uuid().equals(viewer.getUniqueId())) {
      Say.error(viewer, Say.HOMES, yourself);
      return Optional.empty();
    }
    if (!stillFriends(viewer.getUniqueId(), owner.uuid())) {
      Say.error(viewer, Say.HOMES, "You are not friends with " + owner.name() + ".");
      return Optional.empty();
    }
    return found;
  }

  private boolean stillFriends(UUID visitor, UUID owner) {
    return friends().map(port -> port.areFriends(visitor, owner)).orElse(false);
  }

  private static String describe(String owner, HomeError error) {
    return switch (error) {
      case HomeError.NoHomes() -> owner + " has no homes shared with you.";
      case HomeError.NotFound(var name, var available) ->
          owner
              + " has no shared home called "
              + name
              + ". Shared with you: "
              + String.join(", ", available.stream().map(PlaceName::value).toList());
      case HomeError.LimitReached(var _), HomeError.Ambiguous(var _) ->
          throw new IllegalStateException("A shared home lookup cannot produce " + error);
    };
  }
}
