package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.BoolArgumentType.bool;
import static com.mojang.brigadier.arguments.BoolArgumentType.getBool;
import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.greedyString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static com.shepherdjerred.thestorm.towns.adapter.paper.TownCommands.asPlayer;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.AccessService;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.LandReceipt;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.bukkit.entity.Player;

final class LandAccessCommands {
  static final Map<String, Duration> TIMES =
      Map.of(
          "30m",
          Duration.ofMinutes(30),
          "2h",
          Duration.ofHours(2),
          "24h",
          Duration.ofDays(1),
          "1d",
          Duration.ofDays(1));
  private static final String TARGET = "player";
  private static final String REASON = "reason";
  private static final String SWITCH = "enabled";
  private final TownService towns;
  private final TownsState state;
  private final AccessService service;
  private final TownCommands.Services runtime;
  private final Names names;
  private final VisitorView visitors;
  private final Map<UUID, Review> reviews = new HashMap<>();

  private sealed interface Review {
    record Invite(PlayerRef target, LandReceipt receipt) implements Review {}

    record Setting(ClaimFlag flag, boolean on) {}

    record Bulk(UUID town, Set<Claim> claims, Setting setting, Instant expires) implements Review {}
  }

  LandAccessCommands(TownService towns, TownCommands.Parts parts) {
    this.towns = towns;
    state = towns.settling().state();
    service = new AccessService(towns.settling());
    runtime = parts.runtime();
    names = parts.members().names();
    visitors = parts.visitors();
  }

  void attachTown(LiteralArgumentBuilder<CommandSourceStack> town) {
    for (var alias : List.of("builder", "build")) {
      var builder = Commands.literal(alias).executes(ctx -> asPlayer(ctx, this::list));
      var target =
          Commands.argument(TARGET, word())
              .suggests(TownCommands::suggestOnline)
              .executes(ctx -> asPlayer(ctx, p -> builder(p, getString(ctx, TARGET), false, "")));
      for (var time : TIMES.keySet()) {
        target.then(
            Commands.literal(time)
                .executes(
                    ctx -> asPlayer(ctx, p -> builder(p, getString(ctx, TARGET), false, time))));
      }
      builder.then(Commands.literal("add").then(target));
      builder.then(
          Commands.literal("remove")
              .then(
                  Commands.argument(TARGET, word())
                      .suggests(TownCommands::suggestOnline)
                      .executes(ctx ->
                          asPlayer(ctx, p -> builder(p, getString(ctx, TARGET), true, "")))));
      town.then(builder);
    }
    var access = Commands.literal("access").executes(ctx -> asPlayer(ctx, this::list));
    for (var action : List.of("block", "restore")) {
      access.then(
          Commands.literal(action)
              .then(
                  Commands.argument(TARGET, word())
                      .suggests(TownCommands::suggestOnline)
                      .then(
                          Commands.argument(REASON, greedyString())
                              .executes(ctx ->
                                  asPlayer(
                                      ctx,
                                      p ->
                                          suspend(
                                              p,
                                              getString(ctx, TARGET),
                                              action.equals("restore"),
                                              getString(ctx, REASON)))))));
    }
    access.then(Commands.literal("confirm").executes(ctx -> asPlayer(ctx, this::confirm)));
    access.then(
        Commands.literal("cancel")
            .executes(ctx ->
                asPlayer(
                    ctx,
                    p -> {
                      reviews.remove(p.getUniqueId());
                      p.sendMessage(Notices.info(TownsCopy.accessCancelled()));
                    })));
    town.then(access);
  }

  void attachClaim(LiteralArgumentBuilder<CommandSourceStack> claim) {
    claim.then(
        Commands.literal("visitor")
            .executes(ctx -> asPlayer(ctx, p -> inspect(p, Optional.empty())))
            .then(
                Commands.argument(TARGET, word())
                    .suggests(TownCommands::suggestOnline)
                    .executes(ctx ->
                        asPlayer(
                            ctx,
                            p ->
                                names.resolve(
                                    p,
                                    getString(ctx, TARGET),
                                    ref -> inspect(p, Optional.of(ref)))))));
    for (var alias : List.of("check", "who")) {
      claim.then(
          Commands.literal(alias)
              .then(
                  Commands.argument(TARGET, word())
                      .suggests(TownCommands::suggestOnline)
                      .executes(ctx ->
                          asPlayer(
                              ctx,
                              p ->
                                  names.resolve(
                                      p, getString(ctx, TARGET), target -> check(p, target))))));
    }
    var flags = Commands.literal("flag");
    for (var flag : ClaimFlag.values()) {
      flags.then(
          Commands.literal(Explanations.flagName(flag))
              .then(
                  Commands.argument(SWITCH, bool())
                      .executes(ctx -> asPlayer(ctx, p -> bulk(p, flag, getBool(ctx, SWITCH))))));
    }
    claim.then(Commands.literal("all").then(flags));
  }

  private Instant now() {
    return towns.settling().clocks().time().instant();
  }

  private void builder(Player player, String target, boolean remove, String length) {
    reviews.remove(player.getUniqueId());
    names.resolve(
        player,
        target,
        ref ->
            preview(
                player,
                ref,
                service.preview(
                    player.getUniqueId(),
                    ref.id(),
                    new AccessService.Request(
                        false, remove, Optional.ofNullable(TIMES.get(length)), "")),
                remove
                    ? TownsCopy.accessRemove(ref.name())
                    : TownsCopy.accessBuilder(
                        ref.name(), length.isEmpty() ? TownsCopy.accessUntil() : length)));
  }

  private void suspend(Player player, String target, boolean remove, String reason) {
    reviews.remove(player.getUniqueId());
    names.resolve(
        player,
        target,
        ref ->
            preview(
                player,
                ref,
                service.preview(
                    player.getUniqueId(),
                    ref.id(),
                    new AccessService.Request(true, remove, Optional.empty(), reason)),
                remove
                    ? TownsCopy.accessRestore(ref.name(), reason)
                    : TownsCopy.accessSuspend(ref.name(), reason)));
  }

  private void preview(
      Player player,
      PlayerRef target,
      Result<LandReceipt, AccessService.Problem> result,
      String details) {
    switch (result) {
      case Result.Err<LandReceipt, AccessService.Problem>(var problem) -> error(player, problem);
      case Result.Ok<LandReceipt, AccessService.Problem>(var receipt) -> {
        reviews.put(player.getUniqueId(), new Review.Invite(target, receipt));
        player.sendMessage(Notices.info(details));
        player.sendMessage(Notices.info(TownsCopy.accessReview()));
      }
    }
  }

  private Optional<UUID> leader(Player player) {
    return state
        .townIdOf(player.getUniqueId())
        .filter(town -> state.manages(player.getUniqueId(), town));
  }

  private Set<Claim> shared(UUID town) {
    var result = new HashSet<Claim>();
    for (var claim : state.claimsOf(town)) if (claim.resident().isEmpty()) result.add(claim);
    return Set.copyOf(result);
  }

  private void bulk(Player player, ClaimFlag flag, boolean on) {
    bulk(player, flag, on, LandPrompt.CHAT);
  }

  void bulk(Player player, ClaimFlag flag, boolean on, LandPrompt prompt) {
    var id = leader(player);
    if (id.isEmpty()) {
      error(player, AccessService.Problem.LEADER);
      return;
    }
    var claims = shared(id.orElseThrow());
    reviews.put(
        player.getUniqueId(),
        new Review.Bulk(
            id.orElseThrow(), claims, new Review.Setting(flag, on), now().plusSeconds(30)));
    var flagName = Explanations.flagName(flag);
    var question =
        TownsCopy.accessBulk(
            on ? TownsCopy.commonFlagStateOn(flagName) : TownsCopy.commonFlagStateOff(flagName),
            claims.size());
    player.sendMessage(Notices.info(question));
    prompt.review(player, question, reviews, this::confirm);
  }

  private void confirm(Player player) {
    var id = player.getUniqueId();
    var review = reviews.remove(id);
    if (review == null) {
      error(player, AccessService.Problem.STALE);
      return;
    }
    switch (review) {
      case Review.Bulk bulk -> applyBulk(player, bulk);
      case Review.Invite(var target, var shown) -> {
        switch (service.confirm(id, shown)) {
          case Result.Err<Change<LandReceipt>, AccessService.Problem>(var problem) ->
              error(player, problem);
          case Result.Ok<Change<LandReceipt>, AccessService.Problem>(var change) ->
              runtime.whenSaved(
                  player,
                  change.saved(),
                  Notices.success(
                      TownsCopy.accessChanged(target.name(), shown.operation().toString())));
        }
      }
    }
  }

  private void applyBulk(Player player, Review.Bulk bulk) {
    if (!now().isBefore(bulk.expires())
        || !leader(player).equals(Optional.of(bulk.town()))
        || !shared(bulk.town()).equals(bulk.claims())) {
      error(player, AccessService.Problem.STALE);
      return;
    }
    switch (towns.setFlagEverywhere(
        player.getUniqueId(), bulk.setting().flag(), bulk.setting().on())) {
      case Result.Ok<Change<Integer>, List<ClaimProblem>>(var change) ->
          runtime.whenSaved(
              player, change.saved(), Notices.success(TownsCopy.accessBulkSaved(change.value())));
      case Result.Err<Change<Integer>, List<ClaimProblem>>(var problems) ->
          problems.forEach(problem ->
              player.sendMessage(
                  Notices.error(
                      Explanations.explain(problem, id -> state.town(id).orElseThrow().name()))));
    }
  }

  private void inspect(Player player, Optional<PlayerRef> target) {
    player.sendMessage(Notices.info(visitors.describe(player, target)));
  }

  private void check(Player player, PlayerRef target) {
    player.sendMessage(Notices.info(visitors.here(player, Optional.of(target))));
  }

  private void list(Player player) {
    if (leader(player).isEmpty()) {
      error(player, AccessService.Problem.LEADER);
      return;
    }
    var invitations = new com.shepherdjerred.thestorm.towns.app.TownInvitations(towns);
    var directory = new TownPeoplePanels.Directory(names, runtime.scheduler().mainThread());
    TownPeoplePanels.entries(
        player,
        invitations,
        directory,
        entries -> {
          if (entries.isEmpty()) player.sendMessage(Notices.info(TownsCopy.accessEmpty()));
          entries.forEach(entry -> player.sendMessage(Notices.info(entry.description())));
        });
  }

  private static void error(Player player, AccessService.Problem problem) {
    player.sendMessage(
        Notices.error(
            switch (problem) {
              case LEADER -> TownsCopy.governanceLeader();
              case MAYOR -> TownsCopy.governanceMayor();
              case TARGET -> TownsCopy.accessTarget();
              case STALE -> TownsCopy.accessStale();
              case REASON -> TownsCopy.accessReason();
              case BUSY -> TownsCopy.commonBusy();
            }));
  }
}
