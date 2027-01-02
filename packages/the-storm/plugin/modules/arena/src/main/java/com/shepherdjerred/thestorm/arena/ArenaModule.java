package com.shepherdjerred.thestorm.arena;

import com.shepherdjerred.thestorm.arena.adapter.content.ContentFiles;
import com.shepherdjerred.thestorm.arena.adapter.db.JooqArenaStatsRead;
import com.shepherdjerred.thestorm.arena.adapter.db.JooqClassRunStore;
import com.shepherdjerred.thestorm.arena.adapter.db.JooqCrystalRewardStore;
import com.shepherdjerred.thestorm.arena.adapter.db.JooqDuelHistory;
import com.shepherdjerred.thestorm.arena.adapter.db.JooqLeaderboardStore;
import com.shepherdjerred.thestorm.arena.adapter.db.JooqRewardStore;
import com.shepherdjerred.thestorm.arena.adapter.db.JooqSnapshotStore;
import com.shepherdjerred.thestorm.arena.adapter.db.JooqSurvivalProgress;
import com.shepherdjerred.thestorm.arena.adapter.discord.ArenaDiscordPosts;
import com.shepherdjerred.thestorm.arena.adapter.discord.ArenaTopCommand;
import com.shepherdjerred.thestorm.arena.adapter.paper.ArenaAnnouncements;
import com.shepherdjerred.thestorm.arena.adapter.paper.ArenaPaper;
import com.shepherdjerred.thestorm.arena.adapter.paper.ChunkKeeper;
import com.shepherdjerred.thestorm.arena.adapter.paper.ServerHooks;
import com.shepherdjerred.thestorm.arena.adapter.remote.FlagsSurvivalGate;
import com.shepherdjerred.thestorm.arena.app.ArenaCatalog;
import com.shepherdjerred.thestorm.arena.app.ArenaEvents;
import com.shepherdjerred.thestorm.arena.app.ArenaIds;
import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.arena.app.ArenaRecords;
import com.shepherdjerred.thestorm.arena.app.ArenaRuns;
import com.shepherdjerred.thestorm.arena.app.DuelResults;
import com.shepherdjerred.thestorm.arena.app.RewardPayer;
import com.shepherdjerred.thestorm.arena.app.store.ArenaStatsRead;
import com.shepherdjerred.thestorm.arena.app.store.DuelHistory;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.arena.ArenaDefinition;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalContent;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalMapContent;
import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.livemap.LiveMapPoints;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Function;
import org.jspecify.annotations.Nullable;

/**
 * The Mob Arena, replacing MobArena: 72 waves with bosses, swarms, cavalry and upgrades, classes,
 * crystal rewards and vault bonuses, and a best-wave leaderboard. Arenas, waves and classes are
 * content under {@code plugins/TheStorm/arena}. Rewards are paid through the economy module, which
 * must be enabled first.
 *
 * <p>Publishes {@link ArenaPresence} (who is in an arena), {@link ArenaRecords} (best waves),
 * {@link ArenaCatalog} (mob-arena ids), {@link ArenaEvents} (game transitions) and {@link
 * ArenaRuns} (finished runs, with each fighter's numbers). When the discord module is on, lobbies,
 * rewarding boss waves and finished runs are announced there; when the messages module is on,
 * lobbies, starts and finished runs are announced in game with join and watch buttons.
 */
public final class ArenaModule implements StormModule {

  private final Function<ModuleContext, ServerHooks> hooks;
  private @Nullable ArenaPaper paper;
  private @Nullable FlagsSurvivalGate gate;
  private ArenaEvents.@Nullable Subscription discordPosts;
  private ArenaEvents.@Nullable Subscription gameAnnouncements;
  private @Nullable Cancellable liveMap;

  /** Arena chunks are held through core's shared {@link ChunkTickets}. */
  public ArenaModule() {
    this(context ->
        new ServerHooks(ChunkKeeper.shared(context.services().require(ChunkTickets.class))));
  }

  /** For tests, which run where chunk tickets are not available. */
  ArenaModule(Function<ModuleContext, ServerHooks> hooks) {
    this.hooks = hooks;
  }

  @Override
  public String id() {
    return "arena";
  }

  @Override
  public void enable(ModuleContext context) {
    var content = ContentFiles.load(context.dataDirectory());
    var survival =
        ConfigFiles.load(
            context.dataDirectory().resolve("arena/survival.yml"), SurvivalContent.class);
    var rustworks =
        ConfigFiles.load(
                context.dataDirectory().resolve("arena/rustworks.yml"), SurvivalMapContent.class)
            .withRules(survival);
    context.database().migrate(id(), getClass().getClassLoader());
    var database = context.database();
    var reset = new com.shepherdjerred.thestorm.arena.adapter.db.JooqPlayerReset(database);
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(
            id(),
            player ->
                CompletableFuture.runAsync(
                        () -> forgetRuns(player), context.scheduler().mainThread())
                    .thenCompose(_ -> reset.reset(player)));
    var leaderboard = new JooqLeaderboardStore(database);
    com.shepherdjerred.thestorm.arena.app.SurvivalGate rollout;
    var flagsUrl = System.getenv("FLAGS_URL");
    var deployment = System.getenv("FLAGS_DEPLOYMENT");
    if (flagsUrl == null || flagsUrl.isBlank() || deployment == null || deployment.isBlank()) {
      rollout = _ -> java.util.concurrent.CompletableFuture.completedFuture(false);
    } else {
      var remote = new FlagsSurvivalGate(java.net.URI.create(flagsUrl), deployment);
      gate = remote;
      rollout = remote;
    }
    var payer =
        new RewardPayer(
            context.services().require(Wallets.class), new JooqCrystalRewardStore(database));
    var _ =
        payer
            .recover()
            .whenComplete((ignored, failure) -> {
              if (failure != null) {
                context
                    .logger()
                    .error("Arena crystal rewards remain pending after startup recovery", failure);
              }
            });
    var history = new JooqDuelHistory(database);
    context.services().provide(DuelHistory.class, history);
    context.services().provide(DuelResults.class, history);
    var app =
        new ArenaPaper.App(
            new JooqSnapshotStore(database),
            new JooqRewardStore(database),
            leaderboard,
            payer,
            context.services().require(MoneyFormatter.class),
            new JooqSurvivalProgress(database),
            rollout,
            new com.shepherdjerred.thestorm.arena.adapter.db.JooqSettlementStore(database),
            new com.shepherdjerred.thestorm.arena.adapter.db.JooqDuelPresets(database),
            context.services().find(GameAnnouncements.class));
    var started =
        ArenaPaper.start(
            context,
            new ArenaPaper.Content(content, java.util.List.of(survival, rustworks)),
            app,
            hooks.apply(context));
    paper = started;
    context.services().provide(ArenaPresence.class, started.presence());
    context
        .services()
        .provide(com.shepherdjerred.thestorm.core.world.ArenaSessions.class, started.presence());
    context
        .services()
        .find(com.shepherdjerred.thestorm.core.safety.ContentSafety.class)
        .ifPresent(safety ->
            safety.evidenceContext(
                "arena", player -> started.presence().arenaOf(player).orElse("none")));
    context.services().provide(ArenaRecords.class, leaderboard);
    context.services().provide(ArenaStatsRead.class, new JooqArenaStatsRead(database));
    context
        .services()
        .provide(
            ArenaCatalog.class,
            new ArenaIds(content.arenas().stream().map(ArenaDefinition::id).toList()));
    context.services().provide(ArenaEvents.class, started.events());
    var classRuns = new JooqClassRunStore(database);
    var _ =
        started
            .runs()
            .subscribe(run -> {
              var _ =
                  classRuns
                      .record(run)
                      .whenComplete((ignored, failure) -> {
                        if (failure != null) {
                          context.logger().error("Could not record the classes played", failure);
                        }
                      });
            });
    context.services().provide(ArenaRuns.class, started.runs());
    discordPosts =
        context
            .services()
            .find(DiscordRelay.class)
            .map(relay ->
                ArenaDiscordPosts.start(
                    relay,
                    leaderboard,
                    content.arenas().stream().map(ArenaDefinition::id).toList(),
                    context.logger()))
            .map(posts -> started.events().subscribe(posts::accept))
            .orElse(null);
    gameAnnouncements =
        context
            .services()
            .find(GameAnnouncements.class)
            .map(games -> new ArenaAnnouncements(games, context.logger()))
            .map(announcer -> started.events().subscribe(announcer::accept))
            .orElse(null);
    context
        .services()
        .find(DiscordRelay.class)
        .ifPresent(relay ->
            relay.addCommand(
                new ArenaTopCommand(leaderboard, content.arenas(), context.logger()).command()));
    var points =
        content.arenas().stream()
            .map(arena -> {
              var point =
                  arena.joinSigns().isEmpty()
                      ? arena.lobby().point()
                      : arena.joinSigns().getFirst().center();
              return new LiveMapPoints.Point(
                  arena.id(), arena.world(), point.x(), point.y(), point.z(), arena.name());
            })
            .toList();
    liveMap =
        LiveMapPoints.start(context, "thestorm-arenas", ArenaCopy.mapSetLabel(), () -> points);
  }

  /** A run a reset player left may still be going; it must not report them. */
  private void forgetRuns(UUID player) {
    if (paper != null) {
      paper.forget(player);
    }
  }

  @Override
  public void disable() {
    if (liveMap != null) {
      liveMap.cancel();
      liveMap = null;
    }
    if (discordPosts != null) {
      discordPosts.close();
      discordPosts = null;
    }
    if (gameAnnouncements != null) {
      gameAnnouncements.close();
      gameAnnouncements = null;
    }
    if (paper != null) {
      paper.stop();
      paper = null;
    }
    if (gate != null) {
      gate.close();
      gate = null;
    }
  }
}
