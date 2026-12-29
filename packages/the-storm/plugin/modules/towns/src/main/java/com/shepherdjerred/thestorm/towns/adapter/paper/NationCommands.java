package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static com.shepherdjerred.thestorm.towns.adapter.paper.TownCommands.asPlayer;

import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.NationService;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit.Action;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit.Diplomacy;
import com.shepherdjerred.thestorm.towns.domain.town.Nation;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.bukkit.entity.Player;

final class NationCommands {
  private static final String NAME = "name";
  private final NationService service;
  private final TownsState state;
  private final TownCommands.Services runtime;
  private final InstantSource clock;
  private final Map<UUID, Review> pending = new HashMap<>();

  private record Review(Diplomacy change, Instant expires) {}

  NationCommands(TownService towns, TownCommands.Services runtime) {
    this.runtime = runtime;
    service = new NationService(towns);
    state = towns.settling().state();
    clock = towns.settling().clocks().time();
  }

  LiteralCommandNode<CommandSourceStack> node(LandPanels panels) {
    var nation = Commands.literal("nation").executes(ctx -> asPlayer(ctx, this::show));
    nation.then(Commands.literal("menu").executes(ctx -> asPlayer(ctx, panels::nation)));
    for (var action : Action.values()) {
      var command = Commands.literal(action.name().toLowerCase(Locale.ROOT));
      switch (action) {
        case CREATE, INVITE, JOIN, REMOVE, TRANSFER ->
            command.then(
                Commands.argument(NAME, word())
                    .executes(ctx -> asPlayer(ctx, p -> preview(p, action, getString(ctx, NAME)))));
        case LEAVE, DISSOLVE, ACCEPT ->
            command.executes(ctx -> asPlayer(ctx, p -> preview(p, action, "")));
      }
      nation.then(command);
    }
    nation.then(Commands.literal("confirm").executes(ctx -> asPlayer(ctx, this::confirm)));
    nation.then(
        Commands.literal("cancel")
            .executes(ctx ->
                asPlayer(
                    ctx,
                    p -> {
                      pending.remove(p.getUniqueId());
                      p.sendMessage(Notices.info(TownsCopy.nationCancel()));
                    })));
    return nation.build();
  }

  private void show(Player player) {
    var id = state.townIdOf(player.getUniqueId());
    if (id.isEmpty()) {
      player.sendMessage(Notices.info(TownsCopy.nationNone()));
      return;
    }
    var town = id.orElseThrow();
    state
        .land()
        .nations()
        .of(town)
        .ifPresentOrElse(
            nation -> {
              members(player, nation);
              if (nation.successor().filter(town::equals).isPresent())
                player.sendMessage(Notices.info(TownsCopy.nationOffer(nation.name())));
              if (town.equals(nation.lead()) && !nation.invited().isEmpty())
                player.sendMessage(Notices.info(TownsCopy.nationInvited(names(nation.invited()))));
            },
            () -> player.sendMessage(Notices.info(TownsCopy.nationNone())));
    for (var invitation : state.land().nations().invitations(town)) {
      player.sendMessage(Notices.info(TownsCopy.nationInvitation(invitation.name())));
    }
  }

  private String names(Set<UUID> ids) {
    return ids.stream()
        .map(id -> state.town(id).orElseThrow().name())
        .sorted()
        .collect(Collectors.joining(", "));
  }

  private void members(Player player, Nation nation) {
    player.sendMessage(
        Notices.info(
            TownsCopy.nationMembers(
                nation.name(),
                state.town(nation.lead()).orElseThrow().name(),
                names(nation.towns()))));
    player.sendMessage(Notices.info(TownsCopy.nationAccess()));
  }

  private void preview(Player player, Action action, String argument) {
    preview(player, action, argument, LandPrompt.CHAT);
  }

  void preview(Player player, Action action, String argument, LandPrompt prompt) {
    var id = player.getUniqueId();
    pending.remove(id);
    switch (service.preview(id, action, argument)) {
      case Result.Err<Diplomacy, NationService.Problem>(var problem) -> error(player, problem);
      case Result.Ok<Diplomacy, NationService.Problem>(var change) -> {
        pending.put(id, new Review(change, clock.instant().plusSeconds(30)));
        var nation = change.affected();
        var name = nation.name();
        var question =
            switch (action) {
              case CREATE ->
                  TownsCopy.nationCreate(name, state.town(change.town()).orElseThrow().name());
              case INVITE -> TownsCopy.nationInvite(argument, name);
              case JOIN -> TownsCopy.nationJoin(name);
              case LEAVE -> TownsCopy.nationLeave(name);
              case REMOVE -> TownsCopy.nationRemove(argument, name);
              case TRANSFER -> TownsCopy.nationTransfer(name, argument);
              case ACCEPT -> TownsCopy.nationAccept(name);
              case DISSOLVE -> TownsCopy.nationDissolve(name);
            };
        player.sendMessage(Notices.info(question));
        prompt.review(player, question + " " + TownsCopy.nationAccess(), pending, this::confirm);
        members(player, nation);
        player.sendMessage(Notices.info(TownsCopy.nationConfirm()));
      }
    }
  }

  private void confirm(Player player) {
    var review = pending.remove(player.getUniqueId());
    if (review == null || !clock.instant().isBefore(review.expires())) {
      error(player, NationService.Problem.STALE);
      return;
    }
    switch (service.confirm(player.getUniqueId(), review.change())) {
      case Result.Err<Change<Diplomacy>, NationService.Problem>(var problem) ->
          error(player, problem);
      case Result.Ok<Change<Diplomacy>, NationService.Problem>(var change) -> {
        var edit = change.value();
        runtime.whenSaved(
            player, change.saved(), Notices.success(TownsCopy.nationSaved(edit.affected().name())));
        var _ =
            change
                .saved()
                .thenRunAsync(() -> notifyMayors(player, edit), runtime.scheduler().mainThread());
      }
    }
  }

  private void notifyMayors(Player player, Diplomacy change) {
    var nation = change.affected();
    if (change.action() == Action.JOIN) {
      notifyJoined(player, change);
    } else if (change.action() == Action.INVITE || change.action() == Action.TRANSFER) {
      state
          .named(change.argument())
          .ifPresent(target -> {
            var mayor = player.getServer().getPlayer(target.owner());
            if (mayor != null)
              mayor.sendMessage(
                  Notices.info(
                      change.action() == Action.INVITE
                          ? TownsCopy.nationInvitation(nation.name())
                          : TownsCopy.nationOffer(nation.name())));
          });
    }
  }

  private void notifyJoined(Player player, Diplomacy change) {
    var nation = change.affected();
    var town = state.town(change.town()).orElseThrow();
    for (var target : nation.towns()) {
      if (target.equals(town.id())) continue;
      var mayor = player.getServer().getPlayer(state.town(target).orElseThrow().owner());
      if (mayor != null)
        mayor.sendMessage(Notices.info(TownsCopy.nationJoined(town.name(), nation.name())));
    }
  }

  private static void error(Player player, NationService.Problem problem) {
    player.sendMessage(
        Notices.error(
            switch (problem) {
              case MAYOR -> TownsCopy.nationMayor();
              case GOVERNOR -> TownsCopy.nationGovernor();
              case NAME -> TownsCopy.nationName();
              case OCCUPIED -> TownsCopy.nationOccupied();
              case NOT_INVITED -> TownsCopy.nationNotInvited();
              case NO_NATION -> TownsCopy.nationNone();
              case NOT_LEAD -> TownsCopy.nationNotLead();
              case TARGET -> TownsCopy.nationTarget();
              case TRANSFER_FIRST -> TownsCopy.nationTransferFirst();
              case NOT_OFFERED -> TownsCopy.nationNotOffered();
              case STALE -> TownsCopy.nationStale();
              case BUSY -> TownsCopy.commonBusy();
            }));
  }
}
