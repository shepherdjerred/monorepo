package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.commands.CommandHelp;
import com.shepherdjerred.thestorm.core.commands.CommandUsage;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.MembershipService;
import com.shepherdjerred.thestorm.towns.app.StaffLandService.Operation;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Stream;
import org.bukkit.command.CommandSender;

/**
 * {@code /town admin assign <town> <player>} and {@code /town admin confirm}, for staff with {@link
 * RegionCommands#ADMIN_PERMISSION}. Assigning makes a player the first mayor of a town held in
 * historical staff custody, after staff have verified the player's reclaim ticket. The player may
 * be offline; they are found through core's player directory. The console may run both; RCON
 * receives only replies sent before the command returns, not those after a lookup or save.
 */
final class TownAdminCommands {

  /** How long staff have to confirm an assignment. */
  static final Duration CONFIRM_WINDOW = Duration.ofSeconds(30);

  private static final String TOWN = "town";
  private static final List<CommandUsage> ADMIN_USAGE =
      List.of(
          new CommandUsage(
              TownsCopy.adminTownUsageAssignCmd(), TownsCopy.adminTownUsageAssignDesc()),
          new CommandUsage(
              TownsCopy.adminTownUsageConfirmCmd(), TownsCopy.adminTownUsageConfirmDesc()),
          new CommandUsage(TownsCopy.adminLandClaimCmd(), TownsCopy.adminLandClaimDesc()),
          new CommandUsage(TownsCopy.adminLandUnclaimCmd(), TownsCopy.adminLandUnclaimDesc()),
          new CommandUsage(TownsCopy.adminLandConfirmCmd(), TownsCopy.adminLandConfirmDesc()),
          new CommandUsage(TownsCopy.adminBonusUsageCmd(), TownsCopy.adminBonusUsageDesc()));

  private final MembershipService members;
  private final TownsState state;
  private final Names names;
  private final TownCommands.Services runtime;
  private final InstantSource time;
  private final StaffGrantCommands grants;
  private final StaffLandCommands land;
  private final Map<String, Pending> confirming = new HashMap<>();
  private final Map<String, Object> resolving = new HashMap<>();

  private record Pending(Instant until, String town, PlayerRef target) {}

  /** What the commands reply with and hand over to. */
  record Parts(Names names, TownCommands.Services runtime, StaffGrantCommands grants) {}

  TownAdminCommands(MembershipService members, TownService towns, Parts parts) {
    this.members = members;
    var settling = towns.settling();
    this.state = settling.state();
    this.names = parts.names();
    this.runtime = parts.runtime();
    this.time = settling.clocks().time();
    this.grants = parts.grants();
    this.land = new StaffLandCommands(towns, runtime);
  }

  /** Adds {@code admin} to {@code /town}; players without the permission never see it. */
  void attach(LiteralArgumentBuilder<CommandSourceStack> town) {
    town.then(
        Commands.literal("admin")
            .requires(source ->
                !com.shepherdjerred.thestorm.core.players.DelegatedCommand.active()
                    && source.getSender().hasPermission(RegionCommands.ADMIN_PERMISSION))
            .executes(context -> help(context.getSource().getSender()))
            .then(
                Commands.literal("help").executes(context -> help(context.getSource().getSender())))
            .then(grants.bonus())
            .then(land.edit(Operation.CLAIM))
            .then(land.edit(Operation.UNCLAIM))
            .then(land.confirm())
            .then(
                Commands.literal("assign")
                    .then(
                        Commands.argument(TOWN, word())
                            .suggests(this::suggestCustody)
                            .then(
                                Commands.argument(TownCommands.PLAYER, word())
                                    .suggests(this::suggestPlayers)
                                    .executes(context -> {
                                      ask(
                                          context.getSource().getSender(),
                                          getString(context, TOWN),
                                          getString(context, TownCommands.PLAYER));
                                      return Command.SINGLE_SUCCESS;
                                    }))))
            .then(
                Commands.literal("confirm")
                    .executes(context -> {
                      confirm(context.getSource().getSender());
                      return Command.SINGLE_SUCCESS;
                    })));
  }

  private static int help(CommandSender sender) {
    ADMIN_USAGE.stream().map(CommandHelp::usageLine).forEach(sender::sendMessage);
    return Command.SINGLE_SUCCESS;
  }

  /** Checks the assignment and asks {@code sender} to confirm it. */
  void ask(CommandSender sender, String townName, String playerName) {
    var senderKey = key(sender);
    confirming.remove(senderKey);
    var request = new Object();
    resolving.put(senderKey, request);
    names.resolve(
        sender,
        playerName,
        target -> {
          if (!resolving.remove(senderKey, request)) {
            return;
          }
          switch (members.checkHistoricalMayor(townName, target)) {
            case Result.Ok<Town, List<TownProblem>>(var town) -> {
              confirming.put(
                  senderKey, new Pending(time.instant().plus(CONFIRM_WINDOW), town.name(), target));
              sender.sendMessage(
                  Notices.info(
                      TownsCopy.adminTownConfirmPrompt(
                          target.name(), town.name(), CONFIRM_WINDOW.toSeconds())));
            }
            case Result.Err<Town, List<TownProblem>>(var problems) -> refuse(sender, problems);
          }
        },
        () -> resolving.remove(senderKey, request));
  }

  /** Assigns what {@code sender} last asked for, checking every rule again. */
  void confirm(CommandSender sender) {
    var senderKey = key(sender);
    resolving.remove(senderKey);
    var pending = confirming.remove(senderKey);
    if (pending == null || time.instant().isAfter(pending.until())) {
      sender.sendMessage(Notices.error(TownsCopy.adminTownNothingPending()));
      return;
    }
    var target = pending.target();
    switch (members.assignHistoricalMayor(pending.town(), target)) {
      case Result.Ok<Change<Town>, List<TownProblem>>(var change) -> {
        var town = change.value();
        var _ =
            change
                .saved()
                .whenCompleteAsync(
                    (ok, failure) -> {
                      if (failure != null) {
                        runtime
                            .logger()
                            .error(
                                "Assigning a historical town's mayor failed; it was undone",
                                failure);
                        sender.sendMessage(Notices.error(TownsCopy.commonSaveFailed()));
                        return;
                      }
                      runtime
                          .logger()
                          .info(
                              "town-mayor-assigned town={} townId={} mayor={} mayorId={} by={}",
                              town.name(),
                              town.id(),
                              target.name(),
                              target.id(),
                              sender.getName());
                      sender.sendMessage(
                          Notices.success(TownsCopy.adminTownAssigned(target.name(), town.name())));
                      var online = names.server().getPlayer(target.id());
                      if (online != null) {
                        online.sendMessage(
                            Notices.success(TownsCopy.adminTownAssignedNotify(town.name())));
                      }
                    },
                    runtime.scheduler().mainThread());
      }
      case Result.Err<Change<Town>, List<TownProblem>>(var problems) -> refuse(sender, problems);
    }
  }

  private static void refuse(CommandSender sender, List<TownProblem> problems) {
    problems.forEach(problem -> sender.sendMessage(Notices.error(Explanations.explain(problem))));
  }

  private static String key(CommandSender sender) {
    return StaffLandCommands.actorKey(sender);
  }

  /** Suggests the towns still in historical custody. */
  private CompletableFuture<Suggestions> suggestCustody(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    state.towns().stream()
        .filter(Town::historicalCustody)
        .map(Town::name)
        .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(builder.getRemainingLowerCase()))
        .sorted(String.CASE_INSENSITIVE_ORDER)
        .forEach(builder::suggest);
    return builder.buildFuture();
  }

  /**
   * Suggests online players and, since a returning player is often offline, the proven builders the
   * heritage catalog records for the chosen town.
   */
  private CompletableFuture<Suggestions> suggestPlayers(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    var town = state.named(getString(context, TOWN));
    var editors =
        state.heritage().sites().stream()
            .filter(site ->
                town.isPresent() && site.activeTownId().equals(Optional.of(town.get().id())))
            .flatMap(site -> site.editors().stream())
            .map(HeritageSite.Editor::name);
    var online = PlayerHandles.visibleNames(context.getSource().getSender());
    Stream.concat(editors, online)
        .distinct()
        .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(builder.getRemainingLowerCase()))
        .forEach(builder::suggest);
    return builder.buildFuture();
  }
}
