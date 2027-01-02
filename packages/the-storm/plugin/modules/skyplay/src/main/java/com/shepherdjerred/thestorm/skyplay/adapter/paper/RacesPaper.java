package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.core.flight.FlightChecks;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.snapshot.RestoreMarker;
import com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotKeeper;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotStore;
import com.shepherdjerred.thestorm.core.snapshot.StoredBelongings;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.qol.app.CombatStatus;
import com.shepherdjerred.thestorm.skyplay.app.BestTimeStore;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import com.shepherdjerred.thestorm.skyplay.domain.race.RacesConfig;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import net.kyori.adventure.text.Component;
import org.bukkit.GameMode;
import org.bukkit.entity.Player;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;

/** Puts glider races on the server. */
public final class RacesPaper {

  private static final Duration TICK = Duration.ofMillis(50);
  private static final Duration BOARDS = Duration.ofSeconds(2);

  /** Where races keep what must survive a restart. */
  public record Stores(SnapshotStore belongings, BestTimeStore times) {}

  private final Races races;
  private final Standings standings;
  private final RaceBoards boards;
  private final List<Listener> listeners;
  private final List<Cancellable> tasks;
  private final Executor mainThread;

  private RacesPaper(Parts parts, List<Listener> listeners, List<Cancellable> tasks) {
    this.races = parts.races();
    this.standings = parts.standings();
    this.boards = parts.boards();
    this.mainThread = parts.mainThread();
    this.listeners = List.copyOf(listeners);
    this.tasks = List.copyOf(tasks);
  }

  private record Parts(Races races, Standings standings, RaceBoards boards, Executor mainThread) {}

  /** Opens the courses in {@code world}; what a crash left behind is read in the background. */
  public static RacesPaper start(
      ModuleContext context, RacesConfig config, String world, Stores stores) {
    var services = context.services();
    var scheduler = context.scheduler();
    var plugin = context.plugin();
    var server = plugin.getServer();
    var standings =
        new Standings(
            config.courses(),
            new Standings.Sources(
                stores.times(),
                PlayerNames.from(context),
                scheduler.mainThread(),
                context.logger()));
    var keeper =
        new SnapshotKeeper(
            new SnapshotKeeper.Parts(
                plugin,
                scheduler,
                context.time(),
                stores.belongings(),
                new RestoreMarker(plugin, "skyplay_restored_snapshot"),
                services.require(SavedPlayerData.class)));
    var races =
        new Races(
            new Races.Host(
                plugin,
                context.time(),
                context.hud().actionBars(),
                services.require(ChunkTickets.class)),
            config.rules(),
            new Races.Belongings(keeper, FlightChecks.on(server)),
            new Races.Ends(player -> refusal(context, player, world), standings::finished));
    services.provide(StoredBelongings.class, player -> races.racer(player).isPresent());
    var desk = new RaceDesk(config.courses(), races, standings, services.require(Menus.class));
    var boards = new RaceBoards(config.courses(), standings, desk);
    var exits = new RaceExits(races, scheduler);
    var access = new RaceAccess(services.require(WorldEntry.class), world, races);
    var listeners = List.of(new RaceGuard(races, config, world), exits, boards, access);
    listeners.forEach(one -> server.getPluginManager().registerEvents(one, plugin));
    exits.load(server.getOnlinePlayers());
    standings.load();
    var command = new RaceCommand(races, desk, access);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> context.commands(event.registrar()).register(command.node()));
    return new RacesPaper(
        new Parts(races, standings, boards, scheduler.mainThread()),
        listeners,
        List.of(
            scheduler.repeatOnMainThread(TICK, TICK, races::tick),
            scheduler.repeatOnMainThread(BOARDS, BOARDS, () -> boards.refresh(server, world)),
            scheduler.repeatOnMainThread(BOARDS, BOARDS, () -> access.refresh(server))));
  }

  private static Optional<Component> refusal(ModuleContext context, Player player, String world) {
    var services = context.services();
    var closed = RaceAccess.refusal(services.require(WorldEntry.class), player, world);
    if (closed.isPresent()) {
      return closed;
    }
    var id = player.getUniqueId();
    if (services.require(CombatStatus.class).inCombat(id)) {
      return Optional.of(Component.text(SkyplayCopy.raceCombat()));
    }
    var free =
        Humans.isHuman(player)
            && !player.isDead()
            && player.getGameMode() == GameMode.SURVIVAL
            && !player.isInsideVehicle()
            && player.getPassengers().isEmpty()
            && services.find(ArenaSessions.class).filter(arena -> arena.contains(id)).isEmpty();
    if (!free) {
      return Optional.of(Component.text(SkyplayCopy.raceBusy()));
    }
    return player.getWorld().getName().equals(world)
        ? Optional.empty()
        : Optional.of(Component.text(SkyplayCopy.raceGone()));
  }

  /** Forgets {@code player}'s times and ends their race. */
  public CompletableFuture<Void> reset(UUID player) {
    return CompletableFuture.runAsync(
            () ->
                races.racer(player).ifPresent(racer -> races.end(racer, SkyplayCopy.raceClosed())),
            mainThread)
        .thenCompose(_ -> standings.reset(player));
  }

  /** Ends every race and takes the boards down. */
  public void stop() {
    tasks.forEach(Cancellable::cancel);
    races.stop();
    boards.clear();
    listeners.forEach(HandlerList::unregisterAll);
  }
}
