package com.shepherdjerred.thestorm.quests.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Nicknames;
import com.shepherdjerred.thestorm.core.players.PaperPlayerNames;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.npcs.app.NpcActions;
import com.shepherdjerred.thestorm.npcs.app.NpcDialogs;
import com.shepherdjerred.thestorm.npcs.app.NpcDirectory;
import com.shepherdjerred.thestorm.npcs.app.NpcMarkers;
import com.shepherdjerred.thestorm.quests.app.PlacedBlockStore;
import com.shepherdjerred.thestorm.quests.app.QuestService;
import com.shepherdjerred.thestorm.quests.app.QuestWorld;
import com.shepherdjerred.thestorm.quests.domain.config.QuestsConfig;
import com.shepherdjerred.thestorm.quests.domain.content.QuestContent;
import com.shepherdjerred.thestorm.quests.domain.view.Journal;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.util.function.BiConsumer;
import org.bukkit.entity.Player;

/** Wires the quests module into Paper: the world, NPCs, listeners, commands and the tick. */
public final class QuestsPaper {

  /** Milliseconds per server tick. */
  private static final long TICK_MILLIS = 50;

  /** The ports quests use from other modules. */
  public record Ports(
      TrackLevels tracks,
      Protection protection,
      NpcDirectory npcs,
      NpcDialogs dialogs,
      NpcActions actions,
      NpcMarkers markers,
      PlayerDirectory players) {}

  private final ModuleContext context;
  private final QuestsConfig config;
  private final Ports ports;
  private final SidebarDisplay sidebars;

  public QuestsPaper(ModuleContext context, QuestsConfig config, Ports ports) {
    this(
        context,
        config,
        ports,
        new Sidebars(context.plugin().getServer(), context.hud().sidebars()));
  }

  QuestsPaper(ModuleContext context, QuestsConfig config, Ports ports, SidebarDisplay sidebars) {
    this.context = context;
    this.config = config;
    this.ports = ports;
    this.sidebars = sidebars;
  }

  /** The world the service acts on. */
  public QuestWorld world(QuestContent content) {
    return new PaperWorld(
        new PaperWorld.Parts(
            context.plugin().getServer(),
            context.scheduler(),
            content,
            ports.tracks(),
            ports.protection(),
            ports.npcs(),
            ports.markers(),
            sidebars,
            context.hud().actionBars(),
            presence(),
            com.shepherdjerred.thestorm.core.snapshot.DeliveryProof.paced(context),
            Duration.ofSeconds(config.spawnedMobSeconds()),
            context.services().require(ActiveSeasons.class)));
  }

  private QuestPresence presence() {
    return new QuestPresence(context.services().require(SealedWorlds.class), context.services());
  }

  /** The journal as a dialog (runtime dialogs are not in MockBukkit). */
  public BiConsumer<Player, Journal.View> dialogJournal(QuestService service) {
    return new JournalDialog(context.plugin().getServer(), context.scheduler(), service)::show;
  }

  /**
   * Registers listeners, commands, NPC hooks and the refresh tick. Returns the tick, to cancel on
   * disable.
   */
  public Cancellable install(
      QuestService service, BiConsumer<Player, Journal.View> journal, PlacedBlockStore placed) {
    var server = context.plugin().getServer();
    context
        .services()
        .require(SealedWorlds.class)
        .sessions()
        .onReturn(id -> {
          if (service.state(id).isEmpty() && !service.handoverPending(id)) {
            var _ = service.join(id);
          } else service.resume(id);
        });
    var placedBlocks =
        new PlacedBlockEvents(
            placed,
            context.time(),
            config.placedBlocks().retention(),
            context.scheduler().mainThread());
    server.getPluginManager().registerEvents(placedBlocks, context.plugin());
    server
        .getPluginManager()
        .registerEvents(
            new QuestListener(
                new QuestListener.Wiring(
                    service,
                    service.content(),
                    sidebars,
                    presence(),
                    config,
                    context.time(),
                    context
                        .services()
                        .require(GameMetrics.class)
                        .counter(
                            "thestorm_quest_events_total",
                            "Quest event decisions by the listener.",
                            java.util.List.of("event", "world", "outcome")),
                    context.logger()),
                placedBlocks),
            context.plugin());
    server
        .getPluginManager()
        .registerEvents(
            new GiverVisits(
                context.services().require(GameCounters.class),
                service.content(),
                config.board().npc()),
            context.plugin());
    var commands =
        new QuestCommands(
            new QuestCommands.Wiring(
                service,
                (player, view) -> {
                  journal.accept(player, view);
                  context
                      .analytics()
                      .interaction(
                          player.getUniqueId(), ProductAnalytics.Action.QUEST_JOURNAL_OPENED);
                },
                new PaperPlayerNames(
                    context.plugin().getServer(),
                    ports.players(),
                    () -> context.services().find(Nicknames.class),
                    context.scheduler().mainThread()),
                presence(),
                context.scheduler().mainThread(),
                context.logger()));
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
    NpcBridge.install(ports.dialogs(), ports.actions(), service);
    // Players already online (after a reload) load their quests too.
    for (var player : server.getOnlinePlayers()) {
      var _ = service.join(player.getUniqueId());
    }
    var period = Duration.ofMillis(config.refreshTicks() * TICK_MILLIS);
    var questTick = context.scheduler().repeatOnMainThread(period, period, service::tick);
    var cleanupPeriod = Duration.ofMinutes(1);
    var cleanup =
        context.scheduler().repeatOnMainThread(cleanupPeriod, cleanupPeriod, placedBlocks::expire);
    return () -> {
      questTick.cancel();
      cleanup.cancel();
    };
  }
}
