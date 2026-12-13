package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.seasonal.app.ConfiguredCalendar;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalCalendar;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.FountainLayout;
import com.shepherdjerred.thestorm.seasonal.domain.FountainProtocol;
import com.shepherdjerred.thestorm.seasonal.domain.Metric;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.titles.app.TitleGrants;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.concurrent.CompletableFuture;
import java.util.function.Predicate;
import java.util.function.Supplier;
import org.bukkit.Material;
import org.bukkit.entity.EntityType;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.jspecify.annotations.Nullable;

/**
 * Wires the seasonal activities into Paper. Nothing runs on a timer: displays, boss bars, contest
 * results and pending rewards are brought up to date when the module enables, when the kill switch
 * changes, when a player joins, and when the console sends an event broadcast.
 */
public final class SeasonalPaper implements Listener {

  /** Validated, repository-owned seasonal content passed to the server adapter. */
  public record Content(
      SeasonalConfig config, FountainLayout fountain, FountainProtocol protocol) {}

  private final SeasonalRuntime runtime;
  private final Deliveries deliveries;
  private final GoalBars bars;
  private final Contributions contributions;
  private final HuntDisplays hunts;
  private final MetricSignals metrics;
  private final ContestResults contests;
  private final WinterVigilFountain fountain;

  private SeasonalPaper(
      SeasonalRuntime runtime,
      Deliveries deliveries,
      GoalBars bars,
      Contributions contributions,
      HuntDisplays hunts,
      MetricSignals metrics,
      ContestResults contests,
      WinterVigilFountain fountain) {
    this.runtime = runtime;
    this.deliveries = deliveries;
    this.bars = bars;
    this.contributions = contributions;
    this.hunts = hunts;
    this.metrics = metrics;
    this.contests = contests;
    this.fountain = fountain;
  }

  /**
   * Validates content against the server, registers listeners and {@code /seasonal}, and starts
   * evaluating the kill switch; {@code evaluate} is null when no Flags provider is configured.
   */
  public static SeasonalPaper start(
      ModuleContext context,
      Content content,
      SeasonalStore store,
      @Nullable Supplier<CompletableFuture<Boolean>> evaluate) {
    var config = content.config();
    var layout = content.fountain();
    var services = context.services();
    var sealed = services.require(SealedWorlds.class);
    var giver =
        new RewardGiver(
            new RewardGiver.Ports(
                services.find(Wallets.class),
                services.find(SpellScrolls.class),
                services.find(StormShards.class)));
    var server = context.plugin().getServer();
    validate(config, giver, world -> server.getWorld(world) != null);
    var mainThread = context.scheduler().mainThread();
    var live = new LiveSwitch(evaluate, context.time(), mainThread, context.logger());
    var calendar = new ConfiguredCalendar(config, context.time(), live);
    var runtime =
        new SeasonalRuntime(
            context.plugin(),
            config,
            calendar,
            live,
            store,
            context.scheduler(),
            context.time(),
            context.random(),
            context.logger(),
            sealed);
    var deliveries = new Deliveries(runtime, giver, services.find(TitleGrants.class));
    var bars = new GoalBars(runtime, context.hud().bossBars());
    var contributions = new Contributions(runtime, bars, deliveries);
    var hunts = new HuntDisplays(runtime, contributions, deliveries);
    var kills = new OrdinaryKills(sealed);
    var metrics = new MetricSignals(runtime, contributions, kills);
    var contests = new ContestResults(runtime, deliveries);
    var fountainWorld = server.getWorld(layout.world());
    if (fountainWorld == null || !layout.world().equals(config.mainWorld())) {
      throw new IllegalArgumentException(
          "the Winter Vigil fountain must be in the seasonal main world");
    }
    var fountain =
        new WinterVigilFountain(
            runtime,
            new FountainWorld(context.plugin(), fountainWorld, layout),
            content.protocol(),
            services.require(ChunkTickets.class));
    var paper =
        new SeasonalPaper(
            runtime, deliveries, bars, contributions, hunts, metrics, contests, fountain);
    var events = server.getPluginManager();
    events.registerEvents(paper, context.plugin());
    events.registerEvents(new DoorVisits(runtime, deliveries), context.plugin());
    events.registerEvents(hunts, context.plugin());
    events.registerEvents(metrics, context.plugin());
    events.registerEvents(
        new MobDrops(runtime, kills, services.find(MobLevels.class)), context.plugin());
    var commands = new SeasonalCommands(runtime, contributions, paper::catchUp, fountain::receipt);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
    live.onChange(running -> {
      fountain.reconcile();
      if (running) {
        paper.resume();
      } else {
        paper.pause();
      }
    });
    if (evaluate == null) {
      context.logger().info("Seasonal events are paused: no flags evaluation configuration");
    }
    for (var player : server.getOnlinePlayers()) {
      deliveries.deliverTitles(player.getUniqueId());
    }
    live.refresh();
    fountain.reconcile();
    return paper;
  }

  /** The calendar other modules read through {@code context.services()}. */
  public SeasonalCalendar calendar() {
    return runtime.calendar();
  }

  /** Flushes progress and ephemeral displays. The seasonal fountain state persists across stops. */
  public void stop() {
    fountain.stop();
    contributions.flush();
    hunts.clear();
    bars.clear();
    metrics.clear();
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    deliveries.deliverTitles(event.getPlayer().getUniqueId());
    runtime.live().refresh();
    fountain.reconcile();
    if (!runtime.live().live()) {
      return;
    }
    var player = event.getPlayer();
    catchUp();
    deliveries.deliver(player);
    hunts.load(player);
  }

  @EventHandler
  public void onQuit(PlayerQuitEvent event) {
    hunts.forget(event.getPlayer());
  }

  /** Inventory restores finish after world and mode events return to their caller. */
  @EventHandler(priority = EventPriority.MONITOR)
  public void onWorldChange(PlayerChangedWorldEvent event) {
    deliveries.afterRestore(event.getPlayer());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onModeChange(PlayerGameModeChangeEvent event) {
    deliveries.afterRestore(event.getPlayer());
  }

  /** Brings displays, bars and contest results up to today (the date may have changed). */
  void catchUp() {
    hunts.reconcile();
    bars.reconcile();
    contests.settleDue();
  }

  private void resume() {
    catchUp();
    for (var player : runtime.plugin().getServer().getOnlinePlayers()) {
      deliveries.deliverTitles(player.getUniqueId());
      deliveries.deliver(player);
      hunts.load(player);
    }
  }

  private void pause() {
    contributions.flush();
    hunts.clear();
    bars.clear();
    metrics.clear();
  }

  /** Every content name the server must know, checked once at enable. */
  static void validate(SeasonalConfig config, RewardGiver giver, Predicate<String> worldLoaded) {
    giver.validate(config);
    for (var event : config.events()) {
      DoorVisits.validate(event.activities(Activity.Doors.class));
      MobDrops.validate(event.activities(Activity.Drops.class));
      HuntDisplays.validate(event.activities(Activity.Hunt.class), worldLoaded);
      validateMetrics(event);
    }
  }

  private static void validateMetrics(SeasonEvent event) {
    for (var activity : event.activities()) {
      var metric =
          switch (activity) {
            case Activity.Goal goal -> goal.metric();
            case Activity.Contest contest -> contest.metric();
            case Activity.Doors _, Activity.Hunt _, Activity.Drops _ -> null;
          };
      switch (metric) {
        case Metric.BlocksPlaced(var materials) -> materials.forEach(SeasonalPaper::block);
        case Metric.ItemsCrafted(var materials) -> materials.forEach(RewardGiver.PaperNames::item);
        case Metric.Delivered(var materials) -> materials.forEach(RewardGiver.PaperNames::item);
        case Metric.MobsKilled(var mobs) -> mobs.forEach(EntityType::valueOf);
        case Metric.CropsHarvested _, Metric.FishCaught _, Metric.HuntFinds _ -> {}
        case null -> {}
      }
    }
  }

  private static void block(String name) {
    var material = Material.getMaterial(name);
    if (material == null || !material.isBlock()) {
      throw new IllegalArgumentException("invalid seasonal block: " + name);
    }
  }
}
