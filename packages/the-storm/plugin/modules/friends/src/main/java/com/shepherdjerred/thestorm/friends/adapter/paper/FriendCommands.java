package com.shepherdjerred.thestorm.friends.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.players.PlayerNameSuggestions;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.friends.app.FriendBook;
import com.shepherdjerred.thestorm.friends.app.FriendService;
import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendProblem;
import com.shepherdjerred.thestorm.friends.domain.FriendsCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.BiFunction;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/**
 * {@code /friend} (and {@code /friends}): requests, answers, removal, the list, pending requests
 * and settings. A player is named by an online name the sender can see, by the name of someone
 * already in their friends or requests, or by any name in the player directory, so offline players
 * can be asked too. Main thread only; directory lookups complete back on it.
 */
public final class FriendCommands {

  private static final String PLAYER = "player";

  private final FriendService service;
  private final FriendBook book;
  private final Server server;
  private final PlayerDirectory directory;
  private final Executor mainThread;
  private final PlayerNameSuggestions names;

  public FriendCommands(
      FriendService service, Server server, PlayerDirectory directory, Executor mainThread) {
    this.service = service;
    this.book = service.book();
    this.server = server;
    this.directory = directory;
    this.mainThread = mainThread;
    this.names = new PlayerNameSuggestions(server, Optional.of(book));
  }

  /** Registers {@code /friend} with its {@code /friends} alias. */
  public void register(CommandRegistrar commands) {
    commands.register(root("friend").build());
  }

  LiteralArgumentBuilder<CommandSourceStack> root(String label) {
    return literal(label)
        .requires(source -> source.getSender() instanceof Player)
        .executes(command -> list(player(command)))
        .then(
            literal("add")
                .then(
                    argument(PLAYER, word())
                        .suggests(names.provider(PlayerNameSuggestions.Scope.ONLINE))
                        .executes(command -> act(command, service::add))))
        .then(
            literal("accept")
                .then(
                    argument(PLAYER, word())
                        .suggests(related(book::incoming))
                        .executes(command -> act(command, service::accept))))
        .then(
            literal("deny")
                .then(
                    argument(PLAYER, word())
                        .suggests(related(book::incoming))
                        .executes(command -> act(command, service::deny))))
        .then(
            literal("remove")
                .then(
                    argument(PLAYER, word())
                        .suggests(
                            related(player -> {
                              var both = new HashSet<>(book.friendsOf(player));
                              both.addAll(book.outgoing(player));
                              return both;
                            }))
                        .executes(command -> act(command, service::remove))))
        .then(literal("list").executes(command -> list(player(command))))
        .then(literal("requests").executes(command -> requests(player(command))))
        .then(
            literal("settings")
                .executes(command -> showSettings(player(command)))
                .then(toggle("notify", service::notifyOnline, this::notifyChanged))
                .then(toggle("tpa", service::tpaAuto, this::tpaChanged)));
  }

  private LiteralArgumentBuilder<CommandSourceStack> toggle(
      String name,
      BiFunction<UUID, Boolean, Result<CompletableFuture<Void>, FriendProblem>> change,
      Function<Boolean, String> confirmation) {
    var node = literal(name);
    for (var state : List.of(true, false)) {
      node.then(
          literal(state ? "on" : "off")
              .executes(command -> {
                var actor = player(command);
                switch (change.apply(actor.getUniqueId(), state)) {
                  case Result.Ok<CompletableFuture<Void>, FriendProblem>(var saved) -> {
                    FriendText.success(actor, confirmation.apply(state));
                    reportFailure(actor, saved);
                  }
                  case Result.Err<CompletableFuture<Void>, FriendProblem>(var problem) ->
                      FriendText.error(actor, FriendText.describe(problem, actor.getName()));
                }
                return Command.SINGLE_SUCCESS;
              }));
    }
    return node;
  }

  private String notifyChanged(boolean on) {
    return on ? FriendsCopy.settingsNotifyOn() : FriendsCopy.settingsNotifyOff();
  }

  private String tpaChanged(boolean on) {
    return on ? FriendsCopy.settingsTpaOn() : FriendsCopy.settingsTpaOff();
  }

  private int act(
      CommandContext<CommandSourceStack> command,
      BiFunction<UUID, UUID, Result<FriendService.Outcome, FriendProblem>> action) {
    var actor = player(command);
    var typed = command.getArgument(PLAYER, String.class);
    resolve(
        actor,
        typed,
        target -> {
          var shown = FriendText.name(book, target);
          switch (action.apply(actor.getUniqueId(), target)) {
            case Result.Ok<FriendService.Outcome, FriendProblem>(var outcome) -> {
              announce(actor, target, shown, outcome.change());
              reportFailure(actor, outcome.saved());
            }
            case Result.Err<FriendService.Outcome, FriendProblem>(var problem) ->
                FriendText.error(actor, FriendText.describe(problem, shown));
          }
        });
    return Command.SINGLE_SUCCESS;
  }

  private void announce(Player actor, UUID target, String shown, FriendChange change) {
    switch (change) {
      case FriendChange.Requested _ -> {
        FriendText.success(actor, FriendsCopy.requestSent(shown));
        online(target)
            .ifPresent(recipient -> recipient.sendMessage(FriendText.request(actor.getName())));
      }
      case FriendChange.Befriended _ -> {
        FriendText.success(actor, FriendsCopy.friendshipAdded(shown));
        online(target)
            .ifPresent(other ->
                FriendText.success(other, FriendsCopy.friendshipAcceptedNotice(actor.getName())));
      }
      case FriendChange.Declined _ -> FriendText.info(actor, FriendsCopy.requestDenied(shown));
      case FriendChange.Withdrawn _ -> FriendText.info(actor, FriendsCopy.requestWithdrawn(shown));
      case FriendChange.Unfriended _ ->
          FriendText.info(actor, FriendsCopy.friendshipRemoved(shown));
    }
  }

  private void reportFailure(Player actor, CompletableFuture<Void> saved) {
    var _ =
        saved.whenCompleteAsync(
            (ok, failure) -> {
              if (failure != null && actor.isOnline()) {
                FriendText.error(actor, FriendsCopy.errorSaveFailed());
              }
            },
            mainThread);
  }

  /**
   * Finds the player {@code typed} names for {@code actor} and runs {@code then} with their id on
   * the main thread. Someone already in the actor's friends or requests wins, then an online player
   * the actor can see, then the player directory. A vanished player is found only through the
   * directory, exactly as if they were offline.
   */
  private void resolve(Player actor, String typed, java.util.function.Consumer<UUID> then) {
    var mine = new HashSet<UUID>(book.friendsOf(actor.getUniqueId()));
    mine.addAll(book.incoming(actor.getUniqueId()));
    mine.addAll(book.outgoing(actor.getUniqueId()));
    var known = book.named(mine, typed);
    if (known.isPresent()) {
      then.accept(known.orElseThrow());
      return;
    }
    var online =
        PlayerHandles.online(server, typed)
            .filter(found -> PlayerVisibility.visibleTo(actor, found));
    if (online.isPresent()) {
      var found = online.orElseThrow();
      book.rememberName(found.getUniqueId(), found.getName());
      then.accept(found.getUniqueId());
      return;
    }
    var _ =
        directory
            .byName(typed)
            .whenCompleteAsync(
                (found, failure) -> {
                  if (!actor.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    FriendText.error(actor, FriendsCopy.errorLookupFailed(typed));
                  } else if (found.isEmpty()) {
                    FriendText.error(actor, FriendsCopy.errorUnknownPlayer(typed));
                  } else {
                    var player = found.orElseThrow();
                    book.rememberName(player.uuid(), player.lastName());
                    then.accept(player.uuid());
                  }
                },
                mainThread);
  }

  private int list(Player actor) {
    var friends = book.friendsOf(actor.getUniqueId());
    if (friends.isEmpty()) {
      FriendText.info(actor, FriendsCopy.listEmpty());
      return Command.SINGLE_SUCCESS;
    }
    FriendText.info(actor, FriendsCopy.listHeader(friends.size(), service.limits().maxFriends()));
    friends.stream()
        .map(friend -> new Listed(FriendText.name(book, friend), visibleOnline(actor, friend)))
        .sorted(
            Comparator.comparing(Listed::online)
                .reversed()
                .thenComparing(listed -> listed.name().toLowerCase(Locale.ROOT)))
        .forEach(listed ->
            actor.sendMessage(
                listed.online()
                    ? Component.text(FriendsCopy.listOnline(listed.name()), NamedTextColor.GREEN)
                    : Component.text(FriendsCopy.listOffline(listed.name()), NamedTextColor.GRAY)));
    return Command.SINGLE_SUCCESS;
  }

  private record Listed(String name, boolean online) {}

  private int requests(Player actor) {
    var incoming = book.incomingRequests(actor.getUniqueId());
    var outgoing = book.outgoingRequests(actor.getUniqueId());
    if (incoming.isEmpty() && outgoing.isEmpty()) {
      FriendText.info(actor, FriendsCopy.requestsEmpty());
      return Command.SINGLE_SUCCESS;
    }
    if (!incoming.isEmpty()) {
      FriendText.info(actor, FriendsCopy.requestsIncomingHeader());
      for (var request : incoming) {
        var name = FriendText.name(book, request.sender());
        actor.sendMessage(
            Component.text(FriendsCopy.requestsIncomingLine(name))
                .append(FriendText.answers(name)));
      }
    }
    if (!outgoing.isEmpty()) {
      FriendText.info(actor, FriendsCopy.requestsOutgoingHeader());
      for (var request : outgoing) {
        var name = FriendText.name(book, request.recipient());
        actor.sendMessage(
            Component.text(FriendsCopy.requestsOutgoingLine(name))
                .append(FriendText.withdraw(name)));
      }
    }
    return Command.SINGLE_SUCCESS;
  }

  private int showSettings(Player actor) {
    var settings = book.settings(actor.getUniqueId());
    FriendText.info(
        actor, FriendsCopy.settingsShow(state(settings.notifyOnline()), state(settings.tpaAuto())));
    return Command.SINGLE_SUCCESS;
  }

  private static String state(boolean on) {
    return on ? FriendsCopy.settingsStateOn() : FriendsCopy.settingsStateOff();
  }

  private SuggestionProvider<CommandSourceStack> related(Function<UUID, Set<UUID>> players) {
    return (command, builder) -> {
      if (command.getSource().getSender() instanceof Player actor) {
        var typed = builder.getRemainingLowerCase();
        players.apply(actor.getUniqueId()).stream()
            .flatMap(id ->
                online(id)
                    .filter(player -> PlayerVisibility.visibleTo(actor, player))
                    .map(PlayerHandles::names)
                    .orElseGet(() -> List.of(FriendText.name(book, id)))
                    .stream())
            .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(typed))
            .sorted(String.CASE_INSENSITIVE_ORDER)
            .forEach(builder::suggest);
      }
      return builder.buildFuture();
    };
  }

  private Optional<Player> online(UUID player) {
    return Optional.ofNullable(server.getPlayer(player));
  }

  private boolean visibleOnline(Player viewer, UUID player) {
    var online = server.getPlayer(player);
    return online != null && PlayerVisibility.visibleTo(viewer, online);
  }

  private static Player player(CommandContext<CommandSourceStack> command) {
    return (Player) command.getSource().getSender();
  }
}
