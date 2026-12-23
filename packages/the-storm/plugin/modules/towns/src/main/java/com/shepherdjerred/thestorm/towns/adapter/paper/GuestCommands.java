package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.TownAlliance;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/**
 * {@code /town guest [<player> [30m|2h|24h]]}, {@code /town guest remove <player>}, {@code /town
 * ally [<town>]}, {@code /town ally accept|end <town>}: a named player, or a whole allied town, may
 * place blocks on the town's shared claims and take back their own until the pass runs out or the
 * alliance ends. No permission lists: a pass is a person and a length of time.
 */
final class GuestCommands {

  private static final String TOWN = "town";
  private static final Map<String, Duration> LENGTHS =
      Map.of("30m", Duration.ofMinutes(30), "2h", Duration.ofHours(2), "24h", Duration.ofHours(24));
  private static final Map<String, String> LENGTH_WORDS =
      Map.of("30m", "30 minutes", "2h", "2 hours", "24h", "24 hours");
  private static final DateTimeFormatter UNTIL =
      DateTimeFormatter.ofPattern("MMM d HH:mm").withZone(ZoneId.systemDefault());

  private final TownService towns;
  private final Names names;
  private final TownCommands.Services runtime;

  GuestCommands(TownService towns, Names names, TownCommands.Services runtime) {
    this.towns = towns;
    this.names = names;
    this.runtime = runtime;
  }

  void attach(LiteralArgumentBuilder<CommandSourceStack> town) {
    var guest =
        Commands.literal("guest")
            .executes(context -> TownCommands.asPlayer(context, this::listGuests));
    guest.then(
        Commands.literal("remove")
            .then(
                Commands.argument(TownCommands.PLAYER, word())
                    .suggests(TownCommands::suggestOnline)
                    .executes(context ->
                        TownCommands.asPlayer(
                            context,
                            player ->
                                names.resolve(
                                    player,
                                    getString(context, TownCommands.PLAYER),
                                    target -> revoke(player, target))))));
    var grant =
        Commands.argument(TownCommands.PLAYER, word())
            .suggests(TownCommands::suggestOnline)
            .executes(context ->
                TownCommands.asPlayer(
                    context,
                    player ->
                        names.resolve(
                            player,
                            getString(context, TownCommands.PLAYER),
                            target -> grant(player, target, "2h"))));
    for (var length : LENGTHS.keySet()) {
      grant.then(
          Commands.literal(length)
              .executes(context ->
                  TownCommands.asPlayer(
                      context,
                      player ->
                          names.resolve(
                              player,
                              getString(context, TownCommands.PLAYER),
                              target -> grant(player, target, length)))));
    }
    guest.then(grant);
    town.then(guest);

    var ally =
        Commands.literal("ally")
            .executes(context -> TownCommands.asPlayer(context, this::listAlliances));
    ally.then(
        Commands.argument(TOWN, word())
            .executes(context ->
                TownCommands.asPlayer(
                    context, player -> request(player, getString(context, TOWN)))));
    ally.then(
        Commands.literal("accept")
            .then(
                Commands.argument(TOWN, word())
                    .executes(context ->
                        TownCommands.asPlayer(
                            context, player -> accept(player, getString(context, TOWN))))));
    ally.then(
        Commands.literal("decline")
            .then(
                Commands.argument(TOWN, word())
                    .executes(context ->
                        TownCommands.asPlayer(
                            context, player -> decline(player, getString(context, TOWN))))));
    ally.then(
        Commands.literal("end")
            .then(
                Commands.argument(TOWN, word())
                    .executes(context ->
                        TownCommands.asPlayer(
                            context, player -> end(player, getString(context, TOWN))))));
    town.then(ally);
  }

  private void grant(Player player, PlayerRef target, String length) {
    var result =
        towns
            .guests()
            .grantGuest(
                player.getUniqueId(),
                target,
                java.util.Objects.requireNonNull(LENGTHS.get(length)));
    switch (result) {
      case Result.Ok<Change<GuestPass>, List<TownProblem>>(var change) -> {
        var town = state().townOf(player.getUniqueId()).orElseThrow();
        runtime.whenSaved(
            player,
            change.saved(),
            Notices.success(
                TownsCopy.townGuestGranted(
                    target.name(),
                    town.name(),
                    java.util.Objects.requireNonNull(LENGTH_WORDS.get(length)))));
        var _ =
            change
                .saved()
                .whenCompleteAsync(
                    (saved, failure) -> {
                      if (failure == null) {
                        tell(
                            target.id(),
                            Notices.info(
                                TownsCopy.townGuestGrantedNotify(
                                    town.name(),
                                    java.util.Objects.requireNonNull(LENGTH_WORDS.get(length)))));
                      }
                    },
                    runtime.scheduler().mainThread());
      }
      case Result.Err<Change<GuestPass>, List<TownProblem>>(var problems) ->
          runtime.refuse(player, problems);
    }
  }

  private void revoke(Player player, PlayerRef target) {
    var result = towns.guests().revokeGuest(player.getUniqueId(), target);
    switch (result) {
      case Result.Ok<Change<GuestPass>, List<TownProblem>>(var change) -> {
        var town = state().town(change.value().townId()).orElseThrow();
        runtime.whenSaved(
            player,
            change.saved(),
            Notices.success(TownsCopy.townGuestRevoked(target.name(), town.name())));
        tell(target.id(), Notices.info(TownsCopy.townGuestRevokedNotify(town.name())));
      }
      case Result.Err<Change<GuestPass>, List<TownProblem>>(var problems) ->
          runtime.refuse(player, problems);
    }
  }

  private void listGuests(Player player) {
    var town = state().townOf(player.getUniqueId());
    if (town.isEmpty()) {
      player.sendMessage(Notices.error(Explanations.explain(new TownProblem.NotInTown())));
      return;
    }
    var held = town.orElseThrow();
    var passes = state().guests().guestPassesOf(held.id());
    if (passes.isEmpty()) {
      player.sendMessage(Notices.info(TownsCopy.townGuestNone()));
      return;
    }
    var _ =
        names
            .namesOf(passes.stream().map(GuestPass::guest).toList())
            .whenComplete((known, failure) -> {
              if (failure != null) {
                player.sendMessage(Notices.error(TownsCopy.townInfoLookupFailed()));
                return;
              }
              player.sendMessage(Notices.info(TownsCopy.townGuestListHeader(held.name())));
              for (var pass : passes) {
                player.sendMessage(
                    Notices.info(
                        TownsCopy.townGuestEntry(
                            java.util.Objects.requireNonNull(known.get(pass.guest())),
                            UNTIL.format(pass.expiresAt()))));
              }
            });
  }

  private void request(Player player, String townName) {
    var result = towns.guests().requestAlliance(player.getUniqueId(), townName);
    switch (result) {
      case Result.Ok<Change<TownAlliance>, List<TownProblem>>(var change) -> {
        var mine = state().townOf(player.getUniqueId()).orElseThrow();
        var other = state().town(change.value().other(mine.id())).orElseThrow();
        if (change.value().status() == TownAlliance.Status.ACTIVE) {
          runtime.whenSaved(
              player, change.saved(), Notices.success(TownsCopy.townAllyAccepted(other.name())));
        } else {
          runtime.whenSaved(
              player,
              change.saved(),
              Notices.success(TownsCopy.townAllyRequested(other.name(), mine.name())));
          afterSaved(
              change,
              () ->
                  tell(
                      other.owner(), Notices.info(TownsCopy.townAllyRequestedNotify(mine.name()))));
        }
      }
      case Result.Err<Change<TownAlliance>, List<TownProblem>>(var problems) ->
          runtime.refuse(player, problems);
    }
  }

  private void accept(Player player, String townName) {
    var result = towns.guests().acceptAlliance(player.getUniqueId(), townName);
    switch (result) {
      case Result.Ok<Change<TownAlliance>, List<TownProblem>>(var change) -> {
        var mine = state().townOf(player.getUniqueId()).orElseThrow();
        var other = state().town(change.value().other(mine.id())).orElseThrow();
        runtime.whenSaved(
            player, change.saved(), Notices.success(TownsCopy.townAllyAccepted(other.name())));
        afterSaved(
            change,
            () -> tell(other.owner(), Notices.info(TownsCopy.townAllyAcceptedNotify(mine.name()))));
      }
      case Result.Err<Change<TownAlliance>, List<TownProblem>>(var problems) ->
          runtime.refuse(player, problems);
    }
  }

  private void decline(Player player, String townName) {
    var result = towns.guests().declineAlliance(player.getUniqueId(), townName);
    switch (result) {
      case Result.Ok<Change<TownAlliance>, List<TownProblem>>(var change) -> {
        var mine = state().townOf(player.getUniqueId()).orElseThrow();
        var other = state().town(change.value().other(mine.id())).orElseThrow();
        runtime.whenSaved(
            player, change.saved(), Notices.success(TownsCopy.townAllyDeclined(other.name())));
        tell(other.owner(), Notices.info(TownsCopy.townAllyDeclinedNotify(mine.name())));
      }
      case Result.Err<Change<TownAlliance>, List<TownProblem>>(var problems) ->
          runtime.refuse(player, problems);
    }
  }

  private void end(Player player, String townName) {
    var result = towns.guests().endAlliance(player.getUniqueId(), townName);
    switch (result) {
      case Result.Ok<Change<TownAlliance>, List<TownProblem>>(var change) -> {
        var mine = state().townOf(player.getUniqueId()).orElseThrow();
        var other = state().town(change.value().other(mine.id())).orElseThrow();
        runtime.whenSaved(
            player, change.saved(), Notices.success(TownsCopy.townAllyEnded(other.name())));
        tell(other.owner(), Notices.info(TownsCopy.townAllyEndedNotify(mine.name())));
      }
      case Result.Err<Change<TownAlliance>, List<TownProblem>>(var problems) ->
          runtime.refuse(player, problems);
    }
  }

  private void listAlliances(Player player) {
    var town = state().townOf(player.getUniqueId());
    if (town.isEmpty()) {
      player.sendMessage(Notices.error(Explanations.explain(new TownProblem.NotInTown())));
      return;
    }
    var held = town.orElseThrow();
    var alliances = state().guests().alliancesOf(held.id());
    if (alliances.isEmpty()) {
      player.sendMessage(Notices.info(TownsCopy.townAllyNone()));
      return;
    }
    player.sendMessage(Notices.info(TownsCopy.townAllyListHeader(held.name())));
    for (var alliance : alliances) {
      var other = state().town(alliance.other(held.id())).orElseThrow();
      var status =
          alliance.status() == TownAlliance.Status.ACTIVE
              ? TownsCopy.townAllyStatusActive()
              : alliance.requestedByTown().equals(held.id())
                  ? TownsCopy.townAllyStatusPendingOut()
                  : TownsCopy.townAllyStatusPendingIn();
      player.sendMessage(Notices.info(TownsCopy.townAllyEntry(other.name(), status)));
    }
  }

  private void afterSaved(Change<TownAlliance> change, Runnable notification) {
    var _ =
        change
            .saved()
            .whenCompleteAsync(
                (saved, failure) -> {
                  if (failure == null) {
                    notification.run();
                  }
                },
                runtime.scheduler().mainThread());
  }

  private void tell(UUID player, Component message) {
    var online = names.server().getPlayer(player);
    if (online != null) {
      online.sendMessage(message);
    }
  }

  private TownsState state() {
    return towns.settling().state();
  }
}
