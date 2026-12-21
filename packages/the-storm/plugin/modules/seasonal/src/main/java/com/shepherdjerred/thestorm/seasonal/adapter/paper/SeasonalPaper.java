package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
import com.shepherdjerred.thestorm.seasonal.app.ConfiguredCalendar;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalCalendar;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.FountainLayout;
import com.shepherdjerred.thestorm.seasonal.domain.FountainProtocol;
import com.shepherdjerred.thestorm.seasonal.domain.Metric;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import com.shepherdjerred.thestorm.seasonal.domain.Signal;
import com.shepherdjerred.thestorm.seasonal.domain.WorldOverlaySpec;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.titles.app.TitleGrants;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.function.Predicate;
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
      SeasonalConfig config,
      FountainLayout fountain,
      FountainProtocol protocol,
      java.util.List<WorldOverlaySpec> overlays) {
    public Content(SeasonalConfig config, FountainLayout fountain, FountainProtocol protocol) {
      this(config, fountain, protocol, java.util.List.of());
    }
  }

  private static final Duration DATE_CHECK_INTERVAL = Duration.ofSeconds(60);

  private final SeasonalRuntime runtime;
  private final Deliveries deliveries;
  private final GoalBars bars;
  private final Contributions contributions;
  private final DoorDisplays doors;
  private final HuntDisplays hunts;
  private final MetricSignals metrics;
  private final ContestResults contests;
  private final WinterVigilFountain fountain;
  private final SeasonalWorldOverlay worldOverlays;
  private final SeasonalCurrencyExpiry expiry;
  private final SeasonalStatsRead statsRead;
  private final Optional<QuestCompletions.Subscription> quests;
  private final Optional<SeasonalPresencePublisher> presence;
  private LocalDate lastDate;
  private @Nullable Cancellable dateWatcher;

  private SeasonalPaper(
      SeasonalRuntime runtime,
      Deliveries deliveries,
      GoalBars bars,
      Contributions contributions,
      DoorDisplays doors,
      HuntDisplays hunts,
      MetricSignals metrics,
      ContestResults contests,
      WinterVigilFountain fountain,
      SeasonalWorldOverlay worldOverlays,
      SeasonalCurrencyExpiry expiry,
      SeasonalStatsRead statsRead,
      Optional<QuestCompletions.Subscription> quests,
      Optional<SeasonalPresencePublisher> presence) {
    this.runtime = runtime;
    this.deliveries = deliveries;
    this.bars = bars;
    this.contributions = contributions;
    this.doors = doors;
    this.hunts = hunts;
    this.metrics = metrics;
    this.contests = contests;
    this.fountain = fountain;
    this.worldOverlays = worldOverlays;
    this.expiry = expiry;
    this.statsRead = statsRead;
    this.quests = quests;
    this.presence = presence;
    this.lastDate = runtime.today();
  }

  /**
   * Validates content against the server, registers listeners and {@code /seasonal}, and starts
   * evaluating the kill switch and presentation flag.
   */
  public static SeasonalPaper start(ModuleContext context, Content content, SeasonalStore store) {
    var config = content.config();
    var layout = content.fountain();
    var services = context.services();
    var sealed = services.require(SealedWorlds.class);
    var giver =
        new RewardGiver(
            new RewardGiver.Ports(
                services.find(Wallets.class),
                services.find(MoneyFormatter.class),
                services.find(SpellScrolls.class),
                services.find(StormShards.class),
                services.find(TitleGrants.class)));
    var server = context.plugin().getServer();
    var questIds = validate(config, giver, world -> server.getWorld(world) != null);
    var live = LiveSwitch.managed(context, ManagedGameplay.SEASONAL_EVENTS, "Seasonal events");
    var calendar = new ConfiguredCalendar(config, context.time(), live);
    var presence =
        services
            .find(SeasonalPresence.class)
            .map(port ->
                new SeasonalPresencePublisher(
                    port,
                    calendar,
                    LiveSwitch.managed(
                        context, ManagedGameplay.SEASONAL_PRESENCE, "Seasonal messages"),
                    config.events()));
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
            sealed,
            context.analytics());
    var analytics = context.analytics();
    var deliveries = new Deliveries(runtime, giver, services.find(TitleGrants.class));
    var bars = new GoalBars(runtime, context.hud().bossBars());
    var contributions =
        new Contributions(runtime, bars, deliveries, services.find(DiscordRelay.class));
    var doors = new DoorDisplays(runtime);
    var items = new SeasonalItemsListener(runtime, analytics);
    var expiry =
        new SeasonalCurrencyExpiry(
            runtime, services.find(Wallets.class), services.find(MoneyFormatter.class), analytics);
    var statsRead = new SeasonalStatsService(runtime);
    SeasonalShopOffers.install(context, items);
    var protection = services.find(Protection.class);
    if (protection.isEmpty()
        && config.events().stream()
            .anyMatch(event -> !event.activities(Activity.Hunt.class).isEmpty())) {
      throw new IllegalStateException("Seasonal hunts require the towns protection service");
    }
    // An ordinary visitor must be able to reach the site even after a land claim changes.
    var hunts =
        new HuntDisplays(
            runtime,
            contributions,
            deliveries,
            location ->
                protection
                    .map(port ->
                        port.check(
                                Protection.SERVER_AUTOMATION,
                                ProtectedAction.TELEPORT_INTO,
                                location)
                            .isAllowed())
                    .orElse(false));
    var kills = new OrdinaryKills(sealed);
    var metrics = new MetricSignals(runtime, contributions, kills);
    var contests = new ContestResults(runtime, deliveries);
    var fountainWorld = server.getWorld(layout.world());
    if (fountainWorld == null || !layout.world().equals(config.mainWorld())) {
      throw new IllegalArgumentException(
          "the Winter Vigil fountain must be in the seasonal main world");
    }
    var tickets = services.require(ChunkTickets.class);
    var fountain =
        new WinterVigilFountain(
            runtime,
            new FountainWorld(context.plugin(), fountainWorld, layout),
            content.protocol(),
            tickets);
    var worldOverlays = SeasonalWorldOverlay.create(runtime, tickets, content.overlays());
    var paper =
        new SeasonalPaper(
            runtime,
            deliveries,
            bars,
            contributions,
            doors,
            hunts,
            metrics,
            contests,
            fountain,
            worldOverlays,
            expiry,
            statsRead,
            watchQuests(context, questIds, contributions),
            presence);
    var events = server.getPluginManager();
    events.registerEvents(paper, context.plugin());
    events.registerEvents(worldOverlays, context.plugin());
    events.registerEvents(doors, context.plugin());
    events.registerEvents(new DoorVisits(runtime, deliveries, doors), context.plugin());
    events.registerEvents(items, context.plugin());
    events.registerEvents(hunts, context.plugin());
    events.registerEvents(metrics, context.plugin());
    events.registerEvents(
        new MobDrops(runtime, kills, services.find(MobLevels.class)), context.plugin());
    var commands =
        new SeasonalCommands(
            runtime,
            contributions,
            new SeasonalCommands.Hooks(
                paper::catchUp, fountain::receipt, worldOverlays::reconcileCommand));
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
    live.onChange(running -> {
      fountain.reconcile();
      worldOverlays.reconcileLoaded();
      if (running) {
        paper.resume();
      } else {
        paper.pause();
      }
    });
    for (var player : server.getOnlinePlayers()) {
      deliveries.deliverTitles(player.getUniqueId());
    }
    presence.ifPresent(SeasonalPresencePublisher::start);
    live.refresh();
    fountain.reconcile();
    worldOverlays.reconcileLoaded();
    paper.startDateWatcher();
    return paper;
  }

  /** The calendar other modules read through {@code context.services()}. */
  public SeasonalCalendar calendar() {
    return runtime.calendar();
  }

  /** Live seasonal progress and leaderboards exported for the {@code stats} module. */
  public SeasonalStatsRead statsRead() {
    return statsRead;
  }

  /** Flushes progress and ephemeral displays. The seasonal fountain state persists across stops. */
  public void stop() {
    if (dateWatcher != null) {
      dateWatcher.cancel();
      dateWatcher = null;
    }
    fountain.stop();
    worldOverlays.stop();
    quests.ifPresent(QuestCompletions.Subscription::close);
    presence.ifPresent(SeasonalPresencePublisher::stop);
    contributions.flush();
    doors.clear();
    hunts.clear();
    bars.clear();
    metrics.clear();
  }

  private void startDateWatcher() {
    dateWatcher =
        runtime
            .scheduler()
            .repeatOnMainThread(
                DATE_CHECK_INTERVAL,
                DATE_CHECK_INTERVAL,
                () -> {
                  var today = runtime.today();
                  if (!today.equals(lastDate)) {
                    lastDate = today;
                    fountain.reconcile();
                    worldOverlays.reconcileLoaded();
                    if (runtime.live().live()) {
                      catchUp();
                    }
                  }
                });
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
    doors.load(player);
    hunts.load(player);
    expiry.notifyOnJoin(player);
  }

  @EventHandler
  public void onQuit(PlayerQuitEvent event) {
    doors.forget(event.getPlayer());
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

  /** Brings displays, bars, contest results and currency expirations up to today. */
  void catchUp() {
    presence.ifPresent(SeasonalPresencePublisher::refresh);
    worldOverlays.reconcileLoaded();
    doors.reconcile();
    hunts.reconcile();
    bars.reconcile();
    contests.settleDue();
    expiry.reconcile();
  }

  private void resume() {
    catchUp();
    for (var player : runtime.plugin().getServer().getOnlinePlayers()) {
      deliveries.deliverTitles(player.getUniqueId());
      deliveries.deliver(player);
      doors.load(player);
      hunts.load(player);
      expiry.notifyOnJoin(player);
    }
  }

  private void pause() {
    presence.ifPresent(SeasonalPresencePublisher::refresh);
    contributions.flush();
    doors.clear();
    hunts.clear();
    bars.clear();
    metrics.clear();
  }

  /** Every content name the server must know, checked once at enable. */
  private static Set<String> validate(
      SeasonalConfig config, RewardGiver giver, Predicate<String> worldLoaded) {
    giver.validate(config);
    var questIds = new HashSet<String>();
    for (var event : config.events()) {
      DoorVisits.validate(event.activities(Activity.Doors.class));
      MobDrops.validate(event.activities(Activity.Drops.class));
      HuntDisplays.validate(event.activities(Activity.Hunt.class), worldLoaded);
      validateMetrics(event, questIds);
    }
    return Set.copyOf(questIds);
  }

  /** Routes eligible saved quest completions into the seasonal contribution metrics. */
  static Optional<QuestCompletions.Subscription> watchQuests(
      ModuleContext context, Set<String> questIds, Contributions contributions) {
    if (questIds.isEmpty()) {
      return Optional.empty();
    }
    var completionService = context.services().find(QuestCompletions.class);
    if (completionService.isEmpty()) {
      // Map captures and other partial module profiles can still run seasonal world activities.
      context.logger().info("Quest-based seasonal goals require the quests module");
      return Optional.empty();
    }
    var quests = completionService.orElseThrow();
    for (var quest : questIds) {
      if (!quests.hasQuest(quest)) {
        throw new IllegalArgumentException("seasonal metric names an unknown quest: " + quest);
      }
    }
    return Optional.of(
        quests.onCompletion(completion -> {
          if (completion.ordinarySurvival()) {
            contributions.record(
                completion.player(), new Signal.QuestCompleted(completion.quest()));
          }
        }));
  }

  private static void validateMetrics(SeasonEvent event, Set<String> questIds) {
    for (var activity : event.activities()) {
      var metric =
          switch (activity) {
            case Activity.Goal goal -> goal.metric();
            case Activity.Contest contest -> contest.metric();
            case Activity.Doors _,
                Activity.Hunt _,
                Activity.Drops _,
                Activity.XpBoost _,
                Activity.Content _ ->
                null;
          };
      switch (metric) {
        case Metric.BlocksPlaced(var materials) -> materials.forEach(SeasonalPaper::block);
        case Metric.ItemsCrafted(var materials) -> materials.forEach(RewardGiver.PaperNames::item);
        case Metric.Delivered(var materials) -> materials.forEach(RewardGiver.PaperNames::item);
        case Metric.MobsKilled(var mobs) -> mobs.forEach(EntityType::valueOf);
        case Metric.QuestsCompleted(var quests) -> questIds.addAll(quests);
        case Metric.CropsHarvested _,
            Metric.FishCaught _,
            Metric.IceFishCaught _,
            Metric.HuntFinds _ -> {}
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
