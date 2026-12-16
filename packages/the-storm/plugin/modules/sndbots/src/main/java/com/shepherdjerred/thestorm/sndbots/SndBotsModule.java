package com.shepherdjerred.thestorm.sndbots;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.sndbots.adapter.citizens.CitizensBodies;
import com.shepherdjerred.thestorm.sndbots.adapter.content.NavFiles;
import com.shepherdjerred.thestorm.sndbots.adapter.content.NavResources;
import com.shepherdjerred.thestorm.sndbots.adapter.content.PersonalityFiles;
import com.shepherdjerred.thestorm.sndbots.adapter.content.SndBotsConfig;
import com.shepherdjerred.thestorm.sndbots.adapter.db.JooqBondStore;
import com.shepherdjerred.thestorm.sndbots.adapter.db.JooqPersonalityStatsStore;
import com.shepherdjerred.thestorm.sndbots.adapter.db.JooqSndBotsAnalyticsRead;
import com.shepherdjerred.thestorm.sndbots.adapter.inference.AcceptedModels;
import com.shepherdjerred.thestorm.sndbots.adapter.inference.DiagnosticModels;
import com.shepherdjerred.thestorm.sndbots.adapter.paper.Bodies;
import com.shepherdjerred.thestorm.sndbots.adapter.paper.SndBotsPaper;
import com.shepherdjerred.thestorm.sndbots.adapter.remote.FlagsBondingGate;
import com.shepherdjerred.thestorm.sndbots.adapter.remote.FlagsChatGate;
import com.shepherdjerred.thestorm.sndbots.adapter.remote.FlagsLearningGate;
import com.shepherdjerred.thestorm.sndbots.app.BondCache;
import com.shepherdjerred.thestorm.sndbots.app.BondingGate;
import com.shepherdjerred.thestorm.sndbots.app.ChatGate;
import com.shepherdjerred.thestorm.sndbots.app.NavCatalog;
import com.shepherdjerred.thestorm.sndbots.app.SndBotsAnalyticsRead;
import com.shepherdjerred.thestorm.sndbots.app.StatsCache;
import com.shepherdjerred.thestorm.sndbots.app.learning.DiagnosticInference;
import com.shepherdjerred.thestorm.sndbots.app.learning.LearningGate;
import com.shepherdjerred.thestorm.sndbots.app.learning.MatchLearning;
import java.net.URI;
import java.util.Optional;
import java.util.function.Function;
import java.util.function.Supplier;
import org.bukkit.World;
import org.jspecify.annotations.Nullable;

/**
 * Bot combatants for Red Warfare Search and Destroy. Requires Citizens for the bodies and the rwf
 * module for the match; loads {@code sndbots.yml}, the personalities, every map's nav artifact and
 * the lobby's, migrates its table, reads the personality records back, then wires the Paper side
 * and provides the {@code BotRoster} rwf fills matches from.
 */
public final class SndBotsModule implements StormModule {

  /** The file this module reads from the plugin data folder. */
  public static final String CONFIG = "sndbots.yml";

  /**
   * What tests replace.
   *
   * @param bodies makes the bodies; empty means Citizens, which must then be loaded
   * @param world the match world; empty means the map world rwf runs in, read from snd.yml
   * @param lobbyWorld the lobby world; empty means the lobby world named in snd.yml
   * @param tickTimes the server's recent tick times; empty means the real server's
   * @param chatGate the bot chat flag; empty means Flags from {@code FLAGS_URL} and {@code
   *     FLAGS_DEPLOYMENT}, closed when either is unset
   */
  public record Hooks(
      Optional<Function<ModuleContext, Bodies>> bodies,
      Optional<World> world,
      Optional<World> lobbyWorld,
      Optional<Supplier<long[]>> tickTimes,
      Optional<ChatGate> chatGate,
      Optional<LearningGate> learningGate,
      Optional<BondingGate> bondingGate) {

    public static Hooks production() {
      return new Hooks(
          Optional.empty(),
          Optional.empty(),
          Optional.empty(),
          Optional.empty(),
          Optional.empty(),
          Optional.empty(),
          Optional.empty());
    }
  }

  private final Hooks hooks;
  private @Nullable SndBotsPaper paper;
  private @Nullable NavResources navResources;
  private @Nullable DiagnosticModels diagnosticModels;
  private @Nullable AcceptedModels acceptedModels;

  public SndBotsModule() {
    this(Hooks.production());
  }

  public SndBotsModule(Hooks hooks) {
    this.hooks = hooks;
  }

  @Override
  public String id() {
    return "sndbots";
  }

  @Override
  public void enable(ModuleContext context) {
    var models =
        new DiagnosticModels(
            new DiagnosticModels.Parts(
                context.dataDirectory().resolve("rwfbots/learning/diagnostic"),
                context.compute(),
                context.random(),
                System::nanoTime));
    diagnosticModels = models;
    context.services().provide(DiagnosticInference.class, models);
    var config = context.loadConfig(CONFIG, SndBotsConfig.class);
    var personalities = PersonalityFiles.load(context.dataDirectory());
    var nav = new NavCatalog();
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.sndbots.app.map.NavLoading.class,
            () -> java.util.Set.copyOf(nav.decoded().keySet()));
    var lobby = NavFiles.loadLobby(context.dataDirectory());
    navResources = new NavResources(context, nav);
    context.database().migrate("rwfbots", getClass().getClassLoader());
    context
        .services()
        .provide(
            SndBotsAnalyticsRead.class,
            new JooqSndBotsAnalyticsRead(context.database(), personalities));
    var store = new JooqPersonalityStatsStore(context.database());
    var stats = new StatsCache();
    var _ =
        store
            .loadAll()
            .whenCompleteAsync(
                (records, failure) -> {
                  if (failure != null) {
                    context.logger().error("sndbots: could not read personality records", failure);
                  } else {
                    stats.load(records);
                    context.logger().info("sndbots: {} personality records loaded", records.size());
                  }
                },
                context.scheduler().mainThread());
    var bondStore = new JooqBondStore(context.database());
    var bondCache = new BondCache();
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(
            id(),
            player ->
                bondStore.deleteForPlayer(player).thenRun(() -> bondCache.evictPlayer(player)));
    var _ =
        bondStore
            .loadAll()
            .whenCompleteAsync(
                (records, failure) -> {
                  if (failure != null) {
                    context.logger().error("sndbots: could not read bond records", failure);
                  } else {
                    bondCache.load(records);
                    context.logger().info("sndbots: {} bond records loaded", records.size());
                  }
                },
                context.scheduler().mainThread());
    var bodies = hooks.bodies().map(make -> make.apply(context)).orElseGet(() -> citizens(context));
    var world = hooks.world().orElseGet(() -> rwfWorld(context, SndWorldName.Worlds::maps));
    var lobbyWorld =
        hooks.lobbyWorld().orElseGet(() -> rwfWorld(context, SndWorldName.Worlds::lobby));
    var accepted =
        new AcceptedModels(
            new AcceptedModels.Parts(
                context.dataDirectory().resolve("rwfbots/learning/accepted/trooper"),
                context.compute(),
                context.random(),
                System::nanoTime));
    acceptedModels = accepted;
    var learning =
        new MatchLearning(
            new MatchLearning.Parts(
                hooks.learningGate().orElseGet(() -> flagsLearningGate(context)),
                accepted,
                decision -> {
                  if (decision.source() == LearningGate.Source.UNAVAILABLE)
                    context
                        .logger()
                        .warn("sndbots: learning flag unavailable; this match stays authored");
                },
                failure ->
                    context.logger().error("sndbots: learning failed for this match", failure)));
    var chatGate =
        config.chat().enabled()
            ? hooks.chatGate().orElseGet(() -> flagsChatGate(context, world))
            : ChatGate.closed();
    var bondingGate =
        config.bonding().enabled()
            ? hooks.bondingGate().orElseGet(() -> flagsBondingGate(context, world))
            : BondingGate.closed();
    paper =
        SndBotsPaper.start(
            context,
            new SndBotsPaper.App(
                config,
                personalities,
                nav,
                stats,
                store,
                bondCache,
                bondStore,
                bondingGate,
                bodies,
                world,
                lobbyWorld,
                hooks.tickTimes().orElseGet(() -> context.plugin().getServer()::getTickTimes),
                chatGate,
                lobby,
                learning));
    context
        .logger()
        .info(
            "sndbots: {} personalities, navigation follows prepared maps, traces {}",
            personalities.active().size(),
            config.traces().enabled() ? "on" : "off");
    context
        .logger()
        .info(
            "sndbots: chat {}",
            config.chat().enabled() ? "on behind the-storm-sndbots-chat-enabled" : "off");
  }

  private static Bodies citizens(ModuleContext context) {
    var plugin = context.plugin().getServer().getPluginManager().getPlugin("Citizens");
    if (plugin == null || !plugin.isEnabled()) {
      throw new IllegalStateException(
          "sndbots needs the Citizens plugin for bot bodies; install it (server/plugins.json) or"
              + " disable sndbots in config.yml");
    }
    var view = context.services().require(com.shepherdjerred.thestorm.snd.app.MatchView.class);
    return CitizensBodies.open(
        context.plugin(),
        uuid -> {},
        new com.shepherdjerred.thestorm.sndbots.adapter.paper.SnapshotCapture.Capabilities(
            view::noFallUntil, context.time()));
  }

  private static BondingGate flagsBondingGate(ModuleContext context, World world) {
    var base = Optional.ofNullable(System.getenv("FLAGS_URL")).filter(v -> !v.isBlank());
    var deployment =
        Optional.ofNullable(System.getenv("FLAGS_DEPLOYMENT")).filter(v -> !v.isBlank());
    if (base.isEmpty() || deployment.isEmpty()) {
      context
          .logger()
          .info("sndbots: bonding flag bootstrap absent; bonding stays open by default");
      return BondingGate.open();
    }
    return new FlagsBondingGate(
        URI.create(base.orElseThrow()), deployment.orElseThrow(), world.getName());
  }

  /** The managed chat flag from the environment; closed, with a warning, when Flags is unset. */
  private static ChatGate flagsChatGate(ModuleContext context, World world) {
    var base = Optional.ofNullable(System.getenv("FLAGS_URL")).filter(v -> !v.isBlank());
    var deployment =
        Optional.ofNullable(System.getenv("FLAGS_DEPLOYMENT")).filter(v -> !v.isBlank());
    if (base.isEmpty() || deployment.isEmpty()) {
      context
          .logger()
          .warn("sndbots: FLAGS_URL or FLAGS_DEPLOYMENT is unset; bots stay silent in chat");
      return ChatGate.closed();
    }
    return new FlagsChatGate(
        URI.create(base.orElseThrow()), deployment.orElseThrow(), world.getName());
  }

  private static LearningGate flagsLearningGate(ModuleContext context) {
    var base = Optional.ofNullable(System.getenv("FLAGS_URL")).filter(v -> !v.isBlank());
    var deployment =
        Optional.ofNullable(System.getenv("FLAGS_DEPLOYMENT")).filter(v -> !v.isBlank());
    if (base.isEmpty() || deployment.isEmpty()) {
      context
          .logger()
          .info("sndbots: learning flag bootstrap absent; ordinary matches stay authored");
      return LearningGate.absent();
    }
    return new FlagsLearningGate(URI.create(base.orElseThrow()), deployment.orElseThrow());
  }

  /** One of the worlds rwf runs in, as its config names it. */
  private static World rwfWorld(
      ModuleContext context, java.util.function.Function<SndWorldName.Worlds, String> which) {
    var name = which.apply(context.loadConfig("snd.yml", SndWorldName.class).worlds());
    var world = context.plugin().getServer().getWorld(name);
    if (world == null) {
      throw new IllegalStateException("snd.yml names world " + name + ", which is not loaded");
    }
    return world;
  }

  /** The Paper side while enabled, for tests. */
  Optional<SndBotsPaper> paper() {
    return Optional.ofNullable(paper);
  }

  @Override
  public void disable() {
    var resources = navResources;
    if (resources != null) {
      resources.close();
      navResources = null;
    }
    var current = paper;
    if (current != null) {
      current.stop();
      paper = null;
    }
    var models = diagnosticModels;
    if (models != null) {
      models.close();
      diagnosticModels = null;
    }
    var accepted = acceptedModels;
    if (accepted != null) {
      accepted.close();
      acceptedModels = null;
    }
  }
}
