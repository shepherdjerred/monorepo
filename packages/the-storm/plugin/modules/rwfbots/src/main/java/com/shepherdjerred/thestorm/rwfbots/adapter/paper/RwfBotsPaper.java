package com.shepherdjerred.thestorm.rwfbots.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.rwf.app.BotActions;
import com.shepherdjerred.thestorm.rwf.app.BotBondView;
import com.shepherdjerred.thestorm.rwf.app.BotRoster;
import com.shepherdjerred.thestorm.rwf.app.CombatModifiers;
import com.shepherdjerred.thestorm.rwf.app.CombatantActions;
import com.shepherdjerred.thestorm.rwf.app.MatchEvents;
import com.shepherdjerred.thestorm.rwf.app.MatchView;
import com.shepherdjerred.thestorm.rwfbots.adapter.content.RwfBotsConfig;
import com.shepherdjerred.thestorm.rwfbots.adapter.record.GzipTraceFiles;
import com.shepherdjerred.thestorm.rwfbots.app.BondCache;
import com.shepherdjerred.thestorm.rwfbots.app.BondStore;
import com.shepherdjerred.thestorm.rwfbots.app.BondingGate;
import com.shepherdjerred.thestorm.rwfbots.app.ChatGate;
import com.shepherdjerred.thestorm.rwfbots.app.DecisionGate;
import com.shepherdjerred.thestorm.rwfbots.app.Governor;
import com.shepherdjerred.thestorm.rwfbots.app.LobbyLoop;
import com.shepherdjerred.thestorm.rwfbots.app.NavCatalog;
import com.shepherdjerred.thestorm.rwfbots.app.PersonalityStatsStore;
import com.shepherdjerred.thestorm.rwfbots.app.StatsCache;
import com.shepherdjerred.thestorm.rwfbots.app.ThinkLoop;
import com.shepherdjerred.thestorm.rwfbots.app.TraceSink;
import com.shepherdjerred.thestorm.rwfbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.PersonalityCatalog;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.util.Optional;
import java.util.function.Supplier;
import org.bukkit.World;
import org.bukkit.event.HandlerList;

/**
 * Wires the bots into Paper: the roster rwf fills matches from, the match bridge, the stimulus
 * listener, the 1-tick ticker, bot chat and the debug command, over the think loop and the
 * governor.
 */
public final class RwfBotsPaper {

  private static final Duration TICK = Duration.ofMillis(50);

  private final ModuleContext context;
  private final Roster roster;
  private final ThinkLoop loop;
  private final MatchBridge bridge;
  private final StimulusCollector stimuli;
  private final DoorVisibility doors;
  private final Cancellable clock;
  private final RwfBotsCommand command;
  private final Optional<GzipTraceFiles> traces;
  private final Optional<BotChat> chat;
  private final Optional<com.shepherdjerred.thestorm.chat.app.Subscription> heard;
  private final BondRuntime bonds;
  private final com.shepherdjerred.thestorm.rwfbots.app.learning.MatchLearning learning;

  private RwfBotsPaper(Parts parts) {
    this.context = parts.context();
    this.roster = parts.roster();
    this.loop = parts.loop();
    this.bridge = parts.bridge();
    this.stimuli = parts.stimuli();
    this.doors = parts.doors();
    this.clock = parts.clock();
    this.command = parts.command();
    this.traces = parts.traces();
    this.chat = parts.chat();
    this.heard = parts.heard();
    this.bonds = parts.bonds();
    this.learning = parts.learning();
  }

  private record Parts(
      ModuleContext context,
      Roster roster,
      ThinkLoop loop,
      MatchBridge bridge,
      StimulusCollector stimuli,
      DoorVisibility doors,
      Cancellable clock,
      RwfBotsCommand command,
      Optional<GzipTraceFiles> traces,
      Optional<BotChat> chat,
      Optional<com.shepherdjerred.thestorm.chat.app.Subscription> heard,
      BondRuntime bonds,
      com.shepherdjerred.thestorm.rwfbots.app.learning.MatchLearning learning) {}

  /**
   * What the module loaded before wiring.
   *
   * @param config {@code rwfbots.yml}
   * @param personalities the catalog
   * @param nav the nav artifacts
   * @param stats the cached records
   * @param store where records are written
   * @param bodies the bodies bots inhabit
   * @param world the match world
   * @param lobbyWorld the lobby world, where bots wait and wander before a match
   * @param tickTimes the server's recent tick times in nanoseconds, for the governor
   * @param chatGate the managed flag that gates bot chat; unused when chat is disabled
   * @param lobby the lobby's baked navigation
   */
  public record App(
      RwfBotsConfig config,
      PersonalityCatalog personalities,
      NavCatalog nav,
      StatsCache stats,
      PersonalityStatsStore store,
      BondCache bondCache,
      BondStore bondStore,
      BondingGate bondingGate,
      Bodies bodies,
      World world,
      World lobbyWorld,
      Supplier<long[]> tickTimes,
      ChatGate chatGate,
      NavArtifact lobby,
      com.shepherdjerred.thestorm.rwfbots.app.learning.MatchLearning learning) {}

  /** Starts the Paper side; rwf's ports must already be published. */
  public static RwfBotsPaper start(ModuleContext module, App app) {
    var services = module.services();
    var view = services.require(MatchView.class);
    var events = services.require(MatchEvents.class);
    var actions = BotActions.over(services.require(CombatantActions.class), view);
    var casting = services.require(com.shepherdjerred.thestorm.rwf.app.TacticalCasting.class);
    var governor = new Governor(app.config().governor().toSettings());
    var traces =
        app.config().traces().enabled()
            ? Optional.of(
                new GzipTraceFiles(
                    module.dataDirectory(),
                    app.config().traces().directory(),
                    module.compute(),
                    app.config().traces().queueCapacity()))
            : Optional.<GzipTraceFiles>empty();
    var loop =
        new ThinkLoop(
            new ThinkLoop.Parts(
                module.compute(),
                app.config().thinkRates(),
                governor,
                traces.<TraceSink>map(t -> t).orElseGet(TraceSink::none),
                System::nanoTime));
    var roster =
        new Roster(
            new Roster.Parts(
                module.plugin().getServer(),
                view,
                app.bodies(),
                app.personalities(),
                app.stats(),
                app.nav(),
                governor,
                app.config(),
                module.random(),
                module.logger()));
    var bonds =
        new BondRuntime(
            new BondRuntime.Parts(
                app.config().bonding().enabled(),
                app.config().bonding().toSettings(),
                Duration.ofSeconds(app.config().bonding().flagRefreshSeconds()),
                app.bondingGate(),
                app.bondCache(),
                app.bondStore(),
                app.personalities(),
                roster,
                loop,
                module.scheduler(),
                module.time(),
                module.logger(),
                module.hud().actionBars()));
    roster.bonding(bonds);
    bonds.start();
    var stimuli =
        new StimulusCollector(
            services.require(com.shepherdjerred.thestorm.rwf.app.BattleSounds.class),
            module.time());
    // Lobby bodies never use a kit ability, so nothing reports a Rewind landing from here.
    var lobby =
        new LobbyTicker(
            new LobbyTicker.Parts(
                roster,
                new LobbyLoop(module.compute()),
                app.lobby(),
                new BodyDriver(
                    new BodyDriver.Parts(
                        app.bodies(), actions, app.lobbyWorld(), stimuli, bot -> {}, casting)),
                actions,
                app.config(),
                module.time(),
                module.logger()));
    var bridge =
        new MatchBridge(
            new MatchBridge.Parts(
                roster,
                loop,
                actions,
                app.nav(),
                app.stats(),
                app.store(),
                traces,
                app.world(),
                stimuli,
                module.time(),
                module.logger(),
                lobby,
                app.learning(),
                view,
                services.require(com.shepherdjerred.thestorm.rwf.app.MatchSummons.class),
                services.require(com.shepherdjerred.thestorm.rwf.app.NameTags.class),
                services.require(com.shepherdjerred.thestorm.rwf.app.MatchCrates.class),
                bonds));
    var driver =
        new BodyDriver(
            new BodyDriver.Parts(
                app.bodies(), actions, app.world(), stimuli, bridge::rewound, casting));
    var observations =
        new LearningObservations(
            new LearningObservations.Parts(
                roster,
                view,
                module.plugin().getServer(),
                com.shepherdjerred.thestorm.rwfbots.adapter.content.LearningContract.load(),
                module.time(),
                services.require(com.shepherdjerred.thestorm.rwf.app.VisualOcclusion.class)));
    var ticker =
        new BotTicker(
            new BotTicker.Parts(
                roster,
                loop,
                governor,
                new DecisionGate(app.config().think().maxDecisionAgeTicks()),
                driver,
                view,
                app.tickTimes(),
                System::nanoTime,
                lobby,
                observations,
                app.learning(),
                new TacticalObservations(
                    new TacticalObservations.Parts(
                        services.require(com.shepherdjerred.thestorm.rwf.app.VisualOcclusion.class),
                        services.require(com.shepherdjerred.thestorm.rwf.app.TacticalReports.class),
                        module.time())),
                bonds,
                module.logger()));
    module.plugin().getServer().getPluginManager().registerEvents(stimuli, module.plugin());
    var doors =
        new DoorVisibility(
            new DoorVisibility.Parts(app.world(), module.scheduler(), roster, loop, app.nav()));
    module.plugin().getServer().getPluginManager().registerEvents(doors, module.plugin());
    bridge.subscribe(events);
    var command =
        new RwfBotsCommand(
            new RwfBotsCommand.Parts(
                roster,
                loop,
                governor,
                ticker,
                new SlotOverlay(loop, module.scheduler(), app.world()),
                bonds));
    command.registerPermission(module.plugin().getServer().getPluginManager());
    module
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> command.register(module.commands(event.registrar())));
    var clock = module.scheduler().repeatOnMainThread(TICK, TICK, ticker::run);
    var chatConfig = app.config().chat();
    var chat =
        chatConfig.enabled()
            ? Optional.of(
                new BotChat(
                    new BotChat.Parts(
                        chatConfig.toSettings(),
                        Duration.ofSeconds(chatConfig.flagRefreshSeconds()),
                        app.chatGate(),
                        roster,
                        java.util.List.of(app.world(), app.lobbyWorld()),
                        services.require(com.shepherdjerred.thestorm.chat.app.NpcChat.class),
                        module.scheduler(),
                        module.time(),
                        module.logger())))
            : Optional.<BotChat>empty();
    chat.ifPresent(talk -> {
      talk.compose(loop, module.plugin());
      talk.bondedBots(bonds::bondedBotsForHuman);
      bonds.communication(talk);
      ticker.communication(talk);
      driver.communication(talk);
      lobby.communication(talk);
      talk.start(events);
    });
    var heard =
        chat.map(talk ->
            services
                .require(com.shepherdjerred.thestorm.chat.app.ChannelRegistry.class)
                .registerTap(new HeardLines(talk, module.scheduler())));
    services.provide(BotRoster.class, BotRoster.of(roster));
    services.provide(CombatModifiers.class, bonds);
    services.provide(BotBondView.class, bonds);
    services.provide(com.shepherdjerred.thestorm.rwfbots.app.CombatHarness.class, roster.harness());
    services.provide(com.shepherdjerred.thestorm.rwf.app.ObservationSource.class, observations);
    return new RwfBotsPaper(
        new Parts(
            module,
            roster,
            loop,
            bridge,
            stimuli,
            doors,
            clock,
            command,
            traces,
            chat,
            heard,
            bonds,
            app.learning()));
  }

  public Roster roster() {
    return roster;
  }

  public ThinkLoop loop() {
    return loop;
  }

  /** Bot chat, when {@code chat.enabled}. */
  public Optional<BotChat> chat() {
    return chat;
  }

  /** Active bonding runtime. */
  public BondRuntime bonds() {
    return bonds;
  }

  /**
   * Aggregate learning delivery and inference counters; targeting identifiers are not metric
   * labels.
   */
  public com.shepherdjerred.thestorm.rwfbots.app.learning.MatchLearning.Metrics learningMetrics() {
    return learning.metrics();
  }

  /** Stops the ticker and the loop, despawns every bot and closes the trace file. */
  public void stop() {
    clock.cancel();
    bonds.close();
    learning.close();
    bridge.close();
    heard.ifPresent(com.shepherdjerred.thestorm.chat.app.Subscription::cancel);
    chat.ifPresent(BotChat::close);
    HandlerList.unregisterAll(stimuli);
    doors.close();
    command.unregisterPermission(context.plugin().getServer().getPluginManager());
    loop.close();
    roster.clear();
    traces.ifPresent(files -> {
      var _ =
          files
              .end()
              .whenComplete((dropped, failure) -> {
                if (failure != null) {
                  context.logger().error("rwfbots: could not close the trace file", failure);
                }
              });
    });
  }
}
