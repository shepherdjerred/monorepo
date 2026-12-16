package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.BoolArgumentType.bool;
import static com.mojang.brigadier.arguments.BoolArgumentType.getBool;
import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.TownListings;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.app.Treasury;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.claiming.AutoClaim;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import com.shepherdjerred.thestorm.tracks.app.Track;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.entity.Player;

/**
 * {@code /town create|delete|rename|info|list} (with the membership, treasury and staff subcommands
 * of {@link MemberCommands}, {@link TreasuryCommands} and {@link TownAdminCommands}), {@code
 * /claim}, {@code /claim info|show|flag|trust|untrust|auto} and {@code /unclaim}. Changes apply at
 * once; the player hears back once they are saved, or that they were undone if saving failed.
 */
final class TownCommands {

  static final String NAME = "name";

  /** Shown under a historical town's custody line, where returning players look for their town. */
  static final String RECLAIM_HINT = TownsCopy.townReclaimHint();

  static final String PLAYER = "player";
  private static final String FLAG = "flag";
  private static final String VALUE = "value";
  private static final Duration SHOW_FOR = Duration.ofSeconds(60);
  private static final Duration SHOW_AFTER_CHANGE = Duration.ofSeconds(10);

  private final TownService towns;
  private final TownsState state;
  private final Parts parts;

  /**
   * The main-thread services the commands use.
   *
   * @param scheduler completes saves back onto the main thread
   * @param logger records failed saves
   */
  record Services(Scheduler scheduler, ComponentLogger logger, ProductAnalytics analytics) {

    void measured(Player player, CompletableFuture<Void> saved, ProductAnalytics.Action action) {
      var _ =
          saved.whenCompleteAsync(
              (done, failure) -> {
                if (failure == null) analytics.interaction(player.getUniqueId(), action);
              },
              scheduler.mainThread());
    }

    /** Tells {@code player} {@code success} once {@code saved} completes, or that it was undone. */
    void whenSaved(Player player, CompletableFuture<Void> saved, Component success) {
      var _ =
          saved.whenCompleteAsync(
              (ok, failure) -> {
                if (failure != null) {
                  logger.error("Saving a towns change failed; it was undone", failure);
                  player.sendMessage(Notices.error(TownsCopy.commonSaveFailed()));
                  return;
                }
                player.sendMessage(success);
              },
              scheduler.mainThread());
    }

    /**
     * Reports a town change: problems at once; success once saved. The success message is built
     * now, while every town it names certainly exists, and only sent later.
     */
    void report(
        Player player,
        Result<Change<Town>, List<TownProblem>> result,
        Function<Town, Component> message) {
      switch (result) {
        case Result.Ok<Change<Town>, List<TownProblem>>(var change) ->
            whenSaved(player, change.saved(), message.apply(change.value()));
        case Result.Err<Change<Town>, List<TownProblem>>(var problems) -> refuse(player, problems);
      }
    }

    void refuse(Player player, List<TownProblem> problems) {
      problems.forEach(problem -> player.sendMessage(Notices.error(Explanations.explain(problem))));
    }
  }

  /**
   * What the commands use besides the towns themselves.
   *
   * @param members membership subcommands
   * @param treasuryCommands treasury subcommands
   * @param treasury pays out a deleted town's treasury
   * @param levels players' Governor levels
   * @param runtime reports saves
   * @param autoClaim when building in a bordering chunk claims it
   * @param borders draws claim borders for players who ask, and after a claim changes
   * @param admin staff subcommands
   */
  record Parts(
      MemberCommands members,
      TreasuryCommands treasuryCommands,
      Treasury treasury,
      GovernorLevels levels,
      Services runtime,
      AutoClaim autoClaim,
      ClaimBorderView borders,
      TownAdminCommands admin) {}

  TownCommands(TownService towns, TownsState state, Parts parts) {
    this.towns = towns;
    this.state = state;
    this.parts = parts;
  }

  void register(CommandRegistrar commands, TownSettingsMenus settings) {
    commands.register(town(settings));
    commands.register(claim(settings));
    commands.register(unclaim());
  }

  private LiteralCommandNode<CommandSourceStack> town(TownSettingsMenus settings) {
    LiteralArgumentBuilder<CommandSourceStack> town =
        Commands.literal("town").executes(context -> asPlayer(context, this::showTown));
    town.then(Commands.literal("settings").executes(context -> asPlayer(context, settings::town)));
    for (var alias : List.of("create", "new")) {
      town.then(
          Commands.literal(alias)
              .then(
                  Commands.argument(NAME, word())
                      .executes(context ->
                          asPlayer(context, player -> found(player, getString(context, NAME))))));
    }
    for (var alias : List.of("delete", "disband")) {
      town.then(
          Commands.literal(alias)
              .executes(context -> asPlayer(context, player -> delete(player, "")))
              .then(
                  Commands.argument(NAME, word())
                      .executes(context ->
                          asPlayer(context, player -> delete(player, getString(context, NAME))))));
    }
    parts.members().attach(town);
    parts.treasuryCommands().attach(town);
    parts.admin().attach(town);
    town.then(
        Commands.literal("list")
            .executes(context -> showDirectory(context, 1))
            .then(
                Commands.argument(
                        "page", com.mojang.brigadier.arguments.IntegerArgumentType.integer(1))
                    .executes(context ->
                        showDirectory(
                            context,
                            com.mojang.brigadier.arguments.IntegerArgumentType.getInteger(
                                context, "page")))));
    town.then(
        Commands.literal("info")
            .then(
                Commands.argument(
                        NAME, com.mojang.brigadier.arguments.StringArgumentType.greedyString())
                    .suggests((context, builder) -> {
                      new TownListings(state)
                          .matchingNames(builder.getRemainingLowerCase())
                          .forEach(builder::suggest);
                      return builder.buildFuture();
                    })
                    .executes(context -> showDirectoryInfo(context, getString(context, NAME)))));
    return town.build();
  }

  private int showDirectory(CommandContext<CommandSourceStack> context, int page) {
    var listing = new TownListings(state).page(page, 25);
    var sender = context.getSource().getSender();
    var pages = Math.max(1, (listing.total() + 24) / 25);
    if (page > pages) {
      sender.sendMessage(Notices.error(TownsCopy.townListBadPage(pages)));
      return Command.SINGLE_SUCCESS;
    }
    sender.sendMessage(Notices.info(TownsCopy.townListHeader(page, pages, listing.total())));
    listing
        .towns()
        .forEach(town ->
            sender.sendMessage(
                Notices.info(
                    TownsCopy.townListEntry(
                        town.name(),
                        town.kind(),
                        town.members(),
                        town.claims(),
                        town.protectedChunks()))));
    return Command.SINGLE_SUCCESS;
  }

  private int showDirectoryInfo(CommandContext<CommandSourceStack> context, String name) {
    var sender = context.getSource().getSender();
    var listings = new TownListings(state);
    listings
        .info(name)
        .ifPresentOrElse(
            town -> {
              sender.sendMessage(Notices.info(TownsCopy.townInfoHeader(town.name(), town.kind())));
              sender.sendMessage(
                  Notices.info(
                      TownsCopy.townInfoCounts(
                          town.members(), town.claims(), town.protectedChunks())));
              sender.sendMessage(Notices.info(town.custody()));
              if (listings.awaitsMayor(town.name())) {
                sender.sendMessage(Notices.info(RECLAIM_HINT));
              }
              sender.sendMessage(Notices.info(town.boundaries()));
            },
            () -> sender.sendMessage(Notices.error(TownsCopy.townInfoNotFound(name))));
    return Command.SINGLE_SUCCESS;
  }

  private LiteralCommandNode<CommandSourceStack> claim(TownSettingsMenus settings) {
    return Commands.literal("claim")
        .executes(context -> asPlayer(context, this::claimHere))
        .then(
            Commands.literal("personal").executes(context -> asPlayer(context, this::personalHere)))
        .then(Commands.literal("shared").executes(context -> asPlayer(context, this::sharedHere)))
        .then(Commands.literal("info").executes(context -> asPlayer(context, this::describeHere)))
        .then(Commands.literal("show").executes(context -> asPlayer(context, this::showBorders)))
        .then(
            Commands.literal("auto")
                .executes(context -> asPlayer(context, this::showAutoClaim))
                .then(
                    Commands.literal("on")
                        .executes(
                            context -> asPlayer(context, player -> setAutoClaim(player, true))))
                .then(
                    Commands.literal("off")
                        .executes(
                            context -> asPlayer(context, player -> setAutoClaim(player, false)))))
        .then(Commands.literal("settings").executes(context -> asPlayer(context, settings::claim)))
        .then(
            Commands.literal("flag")
                .then(
                    Commands.argument(FLAG, word())
                        .suggests((context, builder) -> {
                          Arrays.stream(ClaimFlag.values())
                              .map(Explanations::flagName)
                              .filter(name -> name.startsWith(builder.getRemainingLowerCase()))
                              .forEach(builder::suggest);
                          return builder.buildFuture();
                        })
                        .then(
                            Commands.argument(VALUE, bool())
                                .executes(context ->
                                    asPlayer(
                                        context,
                                        player ->
                                            setFlag(
                                                player,
                                                getString(context, FLAG),
                                                getBool(context, VALUE)))))))
        .then(friendsCommand())
        .then(trustCommand("trust", true))
        .then(trustCommand("untrust", false))
        .build();
  }

  private LiteralArgumentBuilder<CommandSourceStack> friendsCommand() {
    return Commands.literal("friends")
        .then(
            Commands.literal("on")
                .executes(context ->
                    asPlayer(
                        context,
                        player -> {
                          var _ = friendsEverywhere(player, true);
                        })))
        .then(
            Commands.literal("off")
                .executes(context ->
                    asPlayer(
                        context,
                        player -> {
                          var _ = friendsEverywhere(player, false);
                        })));
  }

  /** Lets the friends of each chunk's resident, or of the owner, work every claim of the town. */
  CompletableFuture<Void> friendsEverywhere(Player player, boolean on) {
    return switch (towns.setFlagEverywhere(player.getUniqueId(), ClaimFlag.FRIENDS, on)) {
      case Result.Ok<Change<Integer>, List<ClaimProblem>>(var change) -> {
        parts
            .runtime()
            .whenSaved(
                player,
                change.saved(),
                Notices.success(
                    on
                        ? TownsCopy.claimFriendsEnabledEverywhere(change.value())
                        : TownsCopy.claimFriendsDisabledEverywhere(change.value())));
        yield change.saved();
      }
      case Result.Err<Change<Integer>, List<ClaimProblem>>(var problems) -> {
        refuseClaim(player, problems);
        yield CompletableFuture.completedFuture(null);
      }
    };
  }

  private LiteralArgumentBuilder<CommandSourceStack> trustCommand(String literal, boolean on) {
    return Commands.literal(literal)
        .then(
            Commands.argument(PLAYER, word())
                .suggests(TownCommands::suggestOnline)
                .executes(context ->
                    asPlayer(
                        context, player -> trustHere(player, getString(context, PLAYER), on))));
  }

  private LiteralCommandNode<CommandSourceStack> unclaim() {
    return Commands.literal("unclaim")
        .executes(context -> asPlayer(context, this::unclaimHere))
        .build();
  }

  private void showTown(Player player) {
    var town = state.townOf(player.getUniqueId());
    if (town.isEmpty()) {
      player.sendMessage(Notices.info(TownsCopy.townShowNone()));
      return;
    }
    if (town.get().isCamp()) {
      player.sendMessage(Notices.info(TownsCopy.townShowCamp()));
      return;
    }
    parts.members().info(player, town.get());
  }

  /** Founds a town; needs Governor I. */
  void found(Player player, String name) {
    if (!player.hasPermission(Track.GOVERNOR.permission(1))) {
      player.sendMessage(Notices.error(TownsCopy.townFoundNeedsGovernor()));
      return;
    }
    var level = parts.levels().of(player);
    var result = towns.found(player.getUniqueId(), name, level);
    onTown(player, result, town -> Notices.success(TownsCopy.townFounded(town.name())));
    if (result instanceof Result.Ok<Change<Town>, List<TownProblem>>(var change))
      parts.runtime().measured(player, change.saved(), ProductAnalytics.Action.TOWN_CREATED);
  }

  /** Deletes the player's town, then pays its durably queued treasury to them. */
  void delete(Player player, String confirmation) {
    var claims = state.townOf(player.getUniqueId()).map(town -> state.claimCount(town.id()));
    var _ =
        parts
            .treasury()
            .delete(player.getUniqueId(), confirmation)
            .whenComplete((result, failure) -> {
              if (failure != null) {
                parts.runtime().logger().error("Deleting a town failed", failure);
                player.sendMessage(Notices.error(TownsCopy.townDeleteFailed()));
                return;
              }
              switch (result) {
                case Result.Err<Change<Town>, List<TownProblem>>(var problems) ->
                    parts.runtime().refuse(player, problems);
                case Result.Ok<Change<Town>, List<TownProblem>>(var change) -> {
                  var _ =
                      change
                          .saved()
                          .whenCompleteAsync(
                              (ignored, saveFailure) -> {
                                if (saveFailure != null) {
                                  parts
                                      .runtime()
                                      .logger()
                                      .error("Deleting a town failed", saveFailure);
                                  player.sendMessage(
                                      Notices.error(
                                          payoutPending(saveFailure)
                                              ? TownsCopy.townDeletePayoutPending()
                                              : TownsCopy.townDeleteSaveFailed()));
                                  return;
                                }
                                player.sendMessage(
                                    Notices.success(
                                        TownsCopy.townDeleted(
                                            change.value().name(), claims.orElse(0))));
                              },
                              parts.runtime().scheduler().mainThread());
                }
              }
            });
  }

  private static boolean payoutPending(Throwable failure) {
    for (var cause = failure; cause != null; cause = cause.getCause()) {
      if (cause instanceof Treasury.PayoutPending) {
        return true;
      }
    }
    return false;
  }

  private void claimHere(Player player) {
    var chunk = chunkOf(player);
    var result = towns.claim(player.getUniqueId(), chunk);
    var _ =
        onClaim(
            player,
            result,
            claim -> Notices.success(TownsCopy.claimClaimed(chunk.x(), chunk.z(), nameOf(claim))));
    if (result instanceof Result.Ok<Change<Claim>, List<ClaimProblem>>(var change)) {
      parts.runtime().measured(player, change.saved(), ProductAnalytics.Action.LAND_CLAIMED);
      showBordersOnceSaved(player, change.saved());
    }
  }

  private void personalHere(Player player) {
    var chunk = chunkOf(player);
    var _ =
        onClaim(
            player,
            towns.personal(player.getUniqueId(), chunk),
            claim -> Notices.success(TownsCopy.claimPersonal(chunk.x(), chunk.z())));
  }

  private void sharedHere(Player player) {
    var chunk = chunkOf(player);
    var _ =
        onClaim(
            player,
            towns.shared(player.getUniqueId(), chunk),
            claim -> Notices.success(TownsCopy.claimShared(chunk.x(), chunk.z())));
  }

  private void unclaimHere(Player player) {
    var chunk = chunkOf(player);
    var result = towns.unclaim(player.getUniqueId(), chunk);
    var _ =
        onClaim(
            player,
            result,
            claim -> Notices.success(TownsCopy.claimUnclaimed(chunk.x(), chunk.z())));
    if (result instanceof Result.Ok<Change<Claim>, List<ClaimProblem>>(var change)) {
      showBordersOnceSaved(player, change.saved());
    }
  }

  /** Shows the new borders for a few seconds once a claim or release is saved. */
  private void showBordersOnceSaved(Player player, CompletableFuture<Void> saved) {
    var _ =
        saved.whenCompleteAsync(
            (ok, failure) -> {
              if (failure == null && player.isOnline()) {
                parts.borders().show(player, SHOW_AFTER_CHANGE);
              }
            },
            parts.runtime().scheduler().mainThread());
  }

  private void showBorders(Player player) {
    if (parts.borders().toggle(player, SHOW_FOR)) {
      player.sendMessage(Notices.info(TownsCopy.claimShowShown(SHOW_FOR.toSeconds())));
    } else {
      player.sendMessage(Notices.info(TownsCopy.claimShowHidden()));
    }
  }

  private void setFlag(Player player, String flagName, boolean on) {
    var flag =
        Arrays.stream(ClaimFlag.values())
            .filter(candidate -> Explanations.flagName(candidate).equals(flagName))
            .findFirst();
    if (flag.isEmpty()) {
      player.sendMessage(
          Notices.error(
              TownsCopy.claimUnknownFlag(
                  flagName,
                  String.join(
                      ", ",
                      Arrays.stream(ClaimFlag.values()).map(Explanations::flagName).toList()))));
      return;
    }
    var _ = setFlag(player, flag.get(), on);
  }

  CompletableFuture<Void> setFlag(Player player, ClaimFlag flag, boolean on) {
    return onClaim(
        player,
        towns.setFlag(player.getUniqueId(), chunkOf(player), flag, on),
        claim ->
            Notices.success(
                TownsCopy.claimFlagSet(
                    Explanations.flagName(flag),
                    on ? TownsCopy.commonStateOn() : TownsCopy.commonStateOff(),
                    Explanations.describe(claim.flags()))));
  }

  private void showAutoClaim(Player player) {
    var holding = state.townOf(player.getUniqueId());
    if (holding.isEmpty()) {
      player.sendMessage(
          Notices.info(Explanations.explain(new ClaimProblem.NotInTown(), this::townName)));
      return;
    }
    var town = holding.get();
    player.sendMessage(
        Notices.info(
            town.autoClaim()
                ? TownsCopy.claimAutoStatusOn(town.name(), parts.autoClaim().blocks())
                : TownsCopy.claimAutoStatusOff(town.name())));
  }

  private void setAutoClaim(Player player, boolean on) {
    switch (towns.setAutoClaim(player.getUniqueId(), on)) {
      case Result.Ok<Change<Town>, List<ClaimProblem>>(var change) ->
          parts
              .runtime()
              .whenSaved(
                  player,
                  change.saved(),
                  Notices.success(
                      TownsCopy.claimAutoToggled(
                          on ? TownsCopy.commonStateOn() : TownsCopy.commonStateOff(),
                          change.value().name())));
      case Result.Err<Change<Town>, List<ClaimProblem>>(var problems) ->
          problems.forEach(problem ->
              player.sendMessage(Notices.error(Explanations.explain(problem, this::townName))));
    }
  }

  /** Trusts (or stops trusting) the named player on the chunk {@code player} stands in. */
  void trustHere(Player player, String name, boolean on) {
    var chunk = chunkOf(player);
    parts
        .members()
        .names()
        .resolve(
            player,
            name,
            target -> {
              var _ = trust(player, chunk, target, on);
            });
  }

  CompletableFuture<Void> trust(Player player, ChunkPos chunk, PlayerRef target, boolean on) {
    return onClaim(
        player,
        towns.trust(player.getUniqueId(), chunk, target, on),
        claim ->
            Notices.success(
                on
                    ? TownsCopy.claimTrusted(target.name())
                    : TownsCopy.claimUntrusted(target.name())));
  }

  private void describeHere(Player player) {
    player.sendMessage(Notices.info(describe(landHere(player))));
  }

  Land landHere(Player player) {
    var location = Guard.position(player);
    return state.landAt(
        Guard.world(location).getName(),
        location.getBlockX(),
        location.getBlockY(),
        location.getBlockZ());
  }

  String describe(Land land) {
    return switch (land) {
      case Land.HeritageLand(var site, _, _) -> TownsCopy.claimDescribeHeritage(site.name());
      case Land.Wilderness _ -> TownsCopy.claimDescribeWilderness();
      case Land.WorkLand(var region) -> TownsCopy.claimDescribeWork(region.name());
      case Land.TownLand(var claim) ->
          TownsCopy.claimDescribeTown(
              nameOf(claim),
              Explanations.describe(claim.flags()),
              claim.trusted().isEmpty()
                  ? ""
                  : TownsCopy.claimDescribeTownTrusted(claim.trusted().size()),
              claim.flags().has(ClaimFlag.FRIENDS)
                  ? (claim.resident().isPresent()
                      ? TownsCopy.claimDescribeTownFriendsResident()
                      : TownsCopy.claimDescribeTownFriendsOwner())
                  : "",
              autoClaimClause(claim.townId()));
      case Land.RegionLand(var region) -> TownsCopy.claimDescribeRegion(region.name());
      case Land.ParcelLand(var parcel) ->
          TownsCopy.claimDescribeParcel(parcel.definition().name(), parcel.phase());
    };
  }

  /** " Auto-claim is on." or off, for the holding with id {@code townId}. */
  private String autoClaimClause(UUID townId) {
    var town =
        state
            .town(townId)
            .orElseThrow(() -> new IllegalStateException("no town " + townId + " holds a claim"));
    return TownsCopy.claimDescribeTownAutoClaim(
        town.autoClaim() ? TownsCopy.commonStateOn() : TownsCopy.commonStateOff());
  }

  private String nameOf(Claim claim) {
    return townName(claim.townId());
  }

  /** A town's name, looked up while handling a command, when every claim's town exists. */
  private String townName(UUID townId) {
    return state
        .town(townId)
        .map(Town::name)
        .orElseThrow(() -> new IllegalStateException("no town " + townId + " holds a claim"));
  }

  static ChunkPos chunkOf(Player player) {
    var location = Guard.position(player);
    return ChunkPos.ofBlock(
        Guard.world(location).getName(), location.getBlockX(), location.getBlockZ());
  }

  private void onTown(
      Player player,
      Result<Change<Town>, List<TownProblem>> result,
      Function<Town, Component> message) {
    parts.runtime().report(player, result, message);
  }

  private CompletableFuture<Void> onClaim(
      Player player,
      Result<Change<Claim>, List<ClaimProblem>> result,
      Function<Claim, Component> message) {
    return switch (result) {
      case Result.Ok<Change<Claim>, List<ClaimProblem>>(var change) -> {
        parts.runtime().whenSaved(player, change.saved(), message.apply(change.value()));
        yield change.saved();
      }
      case Result.Err<Change<Claim>, List<ClaimProblem>>(var problems) -> {
        refuseClaim(player, problems);
        yield CompletableFuture.completedFuture(null);
      }
    };
  }

  private void refuseClaim(Player player, List<ClaimProblem> problems) {
    problems.forEach(problem ->
        player.sendMessage(Notices.error(Explanations.explain(problem, this::townName))));
  }

  static int asPlayer(CommandContext<CommandSourceStack> context, Consumer<Player> action) {
    if (context.getSource().getSender() instanceof Player player) {
      action.accept(player);
    } else {
      context.getSource().getSender().sendMessage(Notices.error(TownsCopy.commonPlayersOnly()));
    }
    return Command.SINGLE_SUCCESS;
  }

  /** Suggests the names of online players. */
  static CompletableFuture<Suggestions> suggestOnline(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    var server = context.getSource().getSender().getServer();
    server.getOnlinePlayers().stream()
        .map(Player::getName)
        .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(builder.getRemainingLowerCase()))
        .forEach(builder::suggest);
    return builder.buildFuture();
  }
}
