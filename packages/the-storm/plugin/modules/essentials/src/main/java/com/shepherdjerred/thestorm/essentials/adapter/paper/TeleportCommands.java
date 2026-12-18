package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;

import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.essentials.app.HomeSignals;
import com.shepherdjerred.thestorm.essentials.app.WarpDirectory;
import com.shepherdjerred.thestorm.essentials.app.store.BackStore;
import com.shepherdjerred.thestorm.essentials.app.store.HomeStore;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import com.shepherdjerred.thestorm.essentials.domain.back.BackEntry;
import com.shepherdjerred.thestorm.essentials.domain.back.BackError;
import com.shepherdjerred.thestorm.essentials.domain.back.BackHistory;
import com.shepherdjerred.thestorm.essentials.domain.config.EssentialsConfig;
import com.shepherdjerred.thestorm.essentials.domain.home.Home;
import com.shepherdjerred.thestorm.essentials.domain.home.HomeError;
import com.shepherdjerred.thestorm.essentials.domain.home.HomeRules;
import com.shepherdjerred.thestorm.essentials.domain.place.PlaceName;
import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import com.shepherdjerred.thestorm.essentials.domain.place.Warp;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.List;
import java.util.Optional;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** {@code /spawn}, homes, {@code /back} and warps. */
final class TeleportCommands {

  private final PaperRuntime runtime;
  private final TeleportFlow flow;
  private final Places places;
  private final EssentialsConfig config;
  private final com.shepherdjerred.thestorm.essentials.app.RuntimeDestinations destinations;
  private final BedHomes beds;
  private final HomeSignals homesSaved;
  private final SharedHomes shared;

  /**
   * Where players can go.
   *
   * @param homes players' homes
   * @param warps server warps
   * @param back {@code /back} history
   * @param protection land protection, asked before a home is set
   * @param beds saved bed homes, cleared when {@code /delhome bed} runs
   * @param homesSaved told when a home is saved
   * @param sharing what the shared-home commands read, and who they ask
   */
  record Places(
      HomeStore homes,
      WarpDirectory warps,
      BackStore back,
      Protection protection,
      SealedWorlds sealed,
      com.shepherdjerred.thestorm.essentials.app.RuntimeDestinations destinations,
      BedHomes beds,
      HomeSignals homesSaved,
      SharedHomes.Scope sharing) {}

  TeleportCommands(
      PaperRuntime runtime, TeleportFlow flow, Places places, EssentialsConfig config) {
    this.runtime = runtime;
    this.flow = flow;
    this.places = places;
    this.config = config;
    this.destinations = places.destinations();
    this.beds = places.beds();
    this.homesSaved = places.homesSaved();
    this.shared = new SharedHomes(runtime, flow, places.sharing());
  }

  void register(CommandRegistrar commands) {
    commands.register(
        literal("spawn")
            .requires(Cmd.permission(EssentialsPermissions.SPAWN))
            .executes(context -> Cmd.asPlayer(context, this::spawn))
            .build());
    registerHomes(commands);
    commands.register(
        literal("back")
            .requires(Cmd.permission(EssentialsPermissions.BACK))
            .executes(context -> Cmd.asPlayer(context, this::back))
            .build());
    registerWarps(commands);
  }

  private void registerHomes(CommandRegistrar commands) {
    commands.register(
        literal("home")
            .requires(Cmd.permission(EssentialsPermissions.HOME))
            .executes(context -> Cmd.asPlayer(context, player -> home(player, Optional.empty())))
            .then(
                shared
                    .shareCommand()
                    .executes(context ->
                        Cmd.asPlayer(
                            context, player -> home(player, Optional.of(new PlaceName("share"))))))
            .then(
                argument("name", word())
                    .suggests(shared.ownHomesAndFriends())
                    .executes(context ->
                        Cmd.asPlayer(
                            context,
                            player ->
                                withName(
                                    player,
                                    Cmd.string(context, "name"),
                                    name -> home(player, Optional.of(name)))))
                    .then(shared.visitCommand()))
            .build());
    commands.register(
        literal("sethome")
            .requires(Cmd.permission(EssentialsPermissions.HOME))
            .executes(
                context -> Cmd.asPlayer(context, player -> setHome(player, HomeRules.DEFAULT_NAME)))
            .then(
                argument("name", word())
                    .executes(context ->
                        Cmd.asPlayer(
                            context,
                            player ->
                                withName(
                                    player,
                                    Cmd.string(context, "name"),
                                    name -> setHome(player, name)))))
            .build());
    commands.register(
        literal("delhome")
            .requires(Cmd.permission(EssentialsPermissions.HOME))
            .then(
                argument("name", word())
                    .suggests(homeNames())
                    .executes(context ->
                        Cmd.asPlayer(
                            context,
                            player ->
                                withName(
                                    player,
                                    Cmd.string(context, "name"),
                                    name -> deleteHome(player, name)))))
            .build());
    commands.register(
        literal("homes")
            .requires(Cmd.permission(EssentialsPermissions.HOME))
            .executes(context -> Cmd.asPlayer(context, this::listHomes))
            .then(shared.listCommand())
            .build());
  }

  private void registerWarps(CommandRegistrar commands) {
    commands.register(
        literal("warp")
            .requires(Cmd.permission(EssentialsPermissions.WARP))
            .executes(context -> Cmd.asPlayer(context, this::listWarps))
            .then(
                argument("name", word())
                    .suggests(Cmd.suggest(this::warpNames))
                    .executes(context ->
                        Cmd.asPlayer(
                            context,
                            player ->
                                withName(
                                    player, Cmd.string(context, "name"), n -> warp(player, n)))))
            .build());
    commands.register(
        literal("setwarp")
            .requires(Cmd.permission(EssentialsPermissions.SET_WARP))
            .then(
                argument("name", word())
                    .executes(context ->
                        Cmd.asPlayer(
                            context,
                            player ->
                                withName(
                                    player, Cmd.string(context, "name"), n -> setWarp(player, n)))))
            .build());
    commands.register(
        literal("delwarp")
            .requires(Cmd.permission(EssentialsPermissions.DEL_WARP))
            .then(
                argument("name", word())
                    .suggests(Cmd.suggest(this::warpNames))
                    .executes(context ->
                        Cmd.asPlayer(
                            context,
                            player ->
                                withName(
                                    player,
                                    Cmd.string(context, "name"),
                                    n -> deleteWarp(player, n)))))
            .build());
  }

  private void spawn(Player player) {
    if (flow.leftThroughExit(player)) {
      return;
    }
    go(player, TeleportKind.SPAWN, destinations.spawn(), EssentialsCopy.teleportDestinationSpawn());
  }

  private void home(Player player, Optional<PlaceName> requested) {
    runtime.onMainCommand(
        places.homes().homes(player.getUniqueId()),
        "loading homes",
        player,
        homes -> {
          if (!player.isOnline()) {
            return;
          }
          switch (HomeRules.resolve(homes, requested)) {
            case Result.Ok<Home, HomeError>(var home) ->
                go(
                    player,
                    TeleportKind.HOME,
                    home.position(),
                    EssentialsCopy.teleportDestinationHome(home.name()));
            case Result.Err<Home, HomeError>(var error) ->
                Say.error(player, Say.HOMES, describe(error));
          }
        });
  }

  private void setHome(Player player, PlaceName name) {
    if (name.equals(HomeRules.BED)) {
      Say.error(player, Say.HOMES, EssentialsCopy.homeBedReserved());
      return;
    }
    if (places.sealed().isSealed(player.getWorld())) {
      Say.error(player, Say.HOMES, EssentialsCopy.homeSealedWorld());
      return;
    }
    var decision =
        places
            .protection()
            .check(player.getUniqueId(), ProtectedAction.SET_HOME, Positions.current(player));
    if (decision instanceof Decision.Denied(var reason)) {
      player.sendMessage(
          HouseStyle.error(
              Say.HOMES, Component.text(EssentialsCopy.homeSetDeniedPrefix()).append(reason)));
      return;
    }
    var home = new Home(name, Positions.of(player));
    runtime.onMainCommand(
        places.homes().set(player.getUniqueId(), home, config.homeLimit()),
        "setting a home",
        player,
        result -> {
          switch (result) {
            case Result.Ok<HomeRules.Change, HomeError>(var change) -> {
              Say.success(
                  player,
                  Say.HOMES,
                  change == HomeRules.Change.CREATED
                      ? EssentialsCopy.homeCreated(name)
                      : EssentialsCopy.homeMoved(name));
              runtime
                  .analytics()
                  .interaction(player.getUniqueId(), ProductAnalytics.Action.HOME_SET);
              homesSaved.saved(player.getUniqueId());
            }
            case Result.Err<HomeRules.Change, HomeError>(var error) ->
                Say.error(player, Say.HOMES, describe(error));
          }
        });
  }

  private void deleteHome(Player player, PlaceName name) {
    runtime.onMainCommand(
        places.homes().delete(player.getUniqueId(), name),
        "deleting a home",
        player,
        deleted -> {
          if (deleted) {
            if (name.equals(HomeRules.BED)) {
              beds.forget(player.getUniqueId());
              player.setRespawnLocation(null, false);
            }
            Say.success(player, Say.HOMES, EssentialsCopy.homeDeleted(name));
          } else {
            Say.error(player, Say.HOMES, EssentialsCopy.homeNotFoundSimple(name));
          }
        });
  }

  private void listHomes(Player player) {
    var id = player.getUniqueId();
    runtime.onMainCommand(
        places.homes().homes(id).thenCombine(places.homes().sharedHomes(id), Listing::new),
        "listing homes",
        player,
        listing -> {
          if (listing.all().isEmpty()) {
            Say.info(player, Say.HOMES, EssentialsCopy.homeNone());
            return;
          }
          var names =
              listing.all().stream()
                  .map(home ->
                      home.name().value()
                          + (listing.shared().contains(home)
                              ? EssentialsCopy.homeListSharedSuffix()
                              : ""))
                  .toList();
          var counted =
              listing.all().stream().filter(home -> !home.name().equals(HomeRules.BED)).count();
          Say.info(
              player,
              Say.HOMES,
              EssentialsCopy.homeList(counted, config.homeLimit(), String.join(", ", names)));
        });
  }

  /** A player's homes, and which of them they share with friends. */
  private record Listing(List<Home> all, List<Home> shared) {}

  private void back(Player player) {
    var capacity = config.teleports().backHistorySize();
    runtime.onMainCommand(
        places.back().history(player.getUniqueId(), capacity),
        "loading /back history",
        player,
        history -> goBack(player, history));
  }

  private void goBack(Player player, BackHistory history) {
    if (!player.isOnline()) {
      return;
    }
    switch (history.select(1)) {
      case Result.Ok<BackEntry, BackError>(var entry) ->
          go(
              player,
              TeleportKind.BACK,
              entry.position(),
              entry.cause() == BackEntry.Cause.DEATH
                  ? EssentialsCopy.teleportDestinationDeath()
                  : EssentialsCopy.teleportDestinationLastLocation());
      case Result.Err<BackEntry, BackError> _ ->
          Say.error(player, Say.TELEPORT, EssentialsCopy.backNone());
    }
  }

  private void warp(Player player, PlaceName name) {
    runtime.onMainCommand(
        places.warps().findReady(name),
        "loading a warp",
        player,
        found ->
            found.ifPresentOrElse(
                warp ->
                    go(
                        player,
                        TeleportKind.WARP,
                        warp.position(),
                        EssentialsCopy.teleportDestinationWarp(name)),
                () -> Say.error(player, Say.WARPS, EssentialsCopy.warpNotFound(name))));
  }

  private void listWarps(Player player) {
    runtime.onMainCommand(
        places.warps().namesReady(),
        "listing warps",
        player,
        names -> {
          if (names.isEmpty()) {
            Say.info(player, Say.WARPS, EssentialsCopy.warpNone());
          } else {
            Say.info(
                player,
                Say.WARPS,
                EssentialsCopy.warpList(
                    String.join(", ", names.stream().map(PlaceName::value).toList())));
          }
        });
  }

  private void setWarp(Player player, PlaceName name) {
    runtime.onMainCommand(
        places.warps().set(new Warp(name, Positions.of(player))),
        "setting a warp",
        player,
        done -> Say.success(player, Say.WARPS, EssentialsCopy.adminWarpSet(name)));
  }

  private void deleteWarp(Player player, PlaceName name) {
    runtime.onMainCommand(
        places.warps().delete(name),
        "deleting a warp",
        player,
        deleted -> {
          if (deleted) {
            Say.success(player, Say.WARPS, EssentialsCopy.adminWarpDeleted(name));
          } else {
            Say.error(player, Say.WARPS, EssentialsCopy.warpNotFound(name));
          }
        });
  }

  private void go(Player player, TeleportKind kind, Position position, String description) {
    Positions.toLocation(runtime.server(), position)
        .ifPresentOrElse(
            location ->
                flow.start(Ticket.self(player, kind, Destination.fixed(location, description))),
            () ->
                Say.error(
                    player, Say.TELEPORT, EssentialsCopy.teleportWorldNotLoaded(position.world())));
  }

  private List<String> warpNames() {
    return places.warps().names().stream().map(PlaceName::value).toList();
  }

  private SuggestionProvider<CommandSourceStack> homeNames() {
    return (context, builder) -> {
      if (!(context.getSource().getSender() instanceof Player player)) {
        return builder.buildFuture();
      }
      return places
          .homes()
          .homes(player.getUniqueId())
          .thenApply(homes -> {
            Cmd.addMatching(builder, homes.stream().map(h -> h.name().value()).toList());
            return builder.build();
          });
    };
  }

  private static void withName(Player player, String input, Consumer<PlaceName> action) {
    switch (PlaceName.parse(input)) {
      case Result.Ok<PlaceName, String>(var name) -> action.accept(name);
      case Result.Err<PlaceName, String>(var error) -> Say.error(player, Say.TELEPORT, error);
    }
  }

  private static String describe(HomeError error) {
    return switch (error) {
      case HomeError.LimitReached(var limit) -> EssentialsCopy.homeLimitReached(limit);
      case HomeError.NoHomes() -> EssentialsCopy.homeNone();
      case HomeError.NotFound(var name, var available) ->
          EssentialsCopy.homeNotFoundWithList(name, join(available));
      case HomeError.Ambiguous(var available) -> EssentialsCopy.homeAmbiguous(join(available));
    };
  }

  private static String join(List<PlaceName> names) {
    return String.join(", ", names.stream().map(PlaceName::value).toList());
  }
}
