package com.shepherdjerred.thestorm.rwfbots;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.rwfbots.adapter.citizens.CitizensBodies;
import com.shepherdjerred.thestorm.rwfbots.adapter.content.NavFiles;
import com.shepherdjerred.thestorm.rwfbots.adapter.content.NavResources;
import com.shepherdjerred.thestorm.rwfbots.adapter.content.PersonalityFiles;
import com.shepherdjerred.thestorm.rwfbots.adapter.content.RwfBotsConfig;
import com.shepherdjerred.thestorm.rwfbots.adapter.db.JooqBondStore;
import com.shepherdjerred.thestorm.rwfbots.adapter.db.JooqPersonalityStatsStore;
import com.shepherdjerred.thestorm.rwfbots.adapter.db.JooqRwfBotsAnalyticsRead;
import com.shepherdjerred.thestorm.rwfbots.adapter.inference.AcceptedModels;
import com.shepherdjerred.thestorm.rwfbots.adapter.inference.DiagnosticModels;
import com.shepherdjerred.thestorm.rwfbots.adapter.paper.Bodies;
import com.shepherdjerred.thestorm.rwfbots.adapter.paper.RwfBotsPaper;
import com.shepherdjerred.thestorm.rwfbots.adapter.remote.FlagsBondingGate;
import com.shepherdjerred.thestorm.rwfbots.adapter.remote.FlagsChatGate;
import com.shepherdjerred.thestorm.rwfbots.adapter.remote.FlagsLearningGate;
import com.shepherdjerred.thestorm.rwfbots.app.BondCache;
import com.shepherdjerred.thestorm.rwfbots.app.BondingGate;
import com.shepherdjerred.thestorm.rwfbots.app.ChatGate;
import com.shepherdjerred.thestorm.rwfbots.app.NavCatalog;
import com.shepherdjerred.thestorm.rwfbots.app.RwfBotsAnalyticsRead;
import com.shepherdjerred.thestorm.rwfbots.app.StatsCache;
import com.shepherdjerred.thestorm.rwfbots.app.learning.DiagnosticInference;
import com.shepherdjerred.thestorm.rwfbots.app.learning.LearningGate;
import com.shepherdjerred.thestorm.rwfbots.app.learning.MatchLearning;
import java.net.URI;
import java.util.Optional;
import java.util.function.Function;
import java.util.function.Supplier;
import org.bukkit.World;
import org.jspecify.annotations.Nullable;

/**
 * Bot combatants for Red Warfare Search and Destroy. Requires Citizens for the bodies and the rwf
 * module for the match; loads {@code rwfbots.yml}, the personalities, every map's nav artifact and
 * the lobby's, migrates its table, reads the personality records back, then wires the Paper side
 * and provides the {@code BotRoster} rwf fills matches from.
 */
public final class RwfBotsModule implements StormModule {

  /** The file this module reads from the plugin data folder. */
  public static final String CONFIG = "rwfbots.yml";

  /**
   * What tests replace.
   *
   * @param bodies makes the bodies; empty means Citizens, which must then be loaded
   * @param world the match world; empty means the map world rwf runs in, read from rwf.yml
   * @param lobbyWorld the lobby world; empty means the lobby world named in rwf.yml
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
  private @Nullable RwfBotsPaper paper;
  private @Nullable NavResources navResources;
  private @Nullable DiagnosticModels diagnosticModels;
  private @Nullable AcceptedModels acceptedModels;

  public RwfBotsModule() {
    this(Hooks.production());
  }

  public RwfBotsModule(Hooks hooks) {
    this.hooks = hooks;
  }

  @Override
  public String id() {
    return "rwfbots";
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
    var config = context.loadConfig(CONFIG, RwfBotsConfig.class);
    var personalities = PersonalityFiles.load(context.dataDirectory());
    var nav = new NavCatalog();
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.rwfbots.app.map.NavLoading.class,
            () -> java.util.Set.copyOf(nav.decoded().keySet()));
    var lobby = NavFiles.loadLobby(context.dataDirectory());
    navResources = new NavResources(context, nav);
    context.database().migrate(id(), getClass().getClassLoader());
    context
        .services()
        .provide(
            RwfBotsAnalyticsRead.class,
            new JooqRwfBotsAnalyticsRead(context.database(), personalities));
    var store = new JooqPersonalityStatsStore(context.database());
    var stats = new StatsCache();
    var _ =
        store
            .loadAll()
            .whenCompleteAsync(
                (records, failure) -> {
                  if (failure != null) {
                    context.logger().error("rwfbots: could not read personality records", failure);
                  } else {
                    stats.load(records);
                    context.logger().info("rwfbots: {} personality records loaded", records.size());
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
                    context.logger().error("rwfbots: could not read bond records", failure);
                  } else {
                    bondCache.load(records);
                    context.logger().info("rwfbots: {} bond records loaded", records.size());
                  }
                },
                context.scheduler().mainThread());
    var bodies = hooks.bodies().map(make -> make.apply(context)).orElseGet(() -> citizens(context));
    var world = hooks.world().orElseGet(() -> rwfWorld(context, RwfWorldName.Worlds::maps));
    var lobbyWorld =
        hooks.lobbyWorld().orElseGet(() -> rwfWorld(context, RwfWorldName.Worlds::lobby));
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
                        .warn("rwfbots: learning flag unavailable; this match stays authored");
                },
                failure ->
                    context.logger().error("rwfbots: learning failed for this match", failure)));
    var chatGate =
        config.chat().enabled()
            ? hooks.chatGate().orElseGet(() -> flagsChatGate(context, world))
            : ChatGate.closed();
    var bondingGate =
        config.bonding().enabled()
            ? hooks.bondingGate().orElseGet(() -> flagsBondingGate(context, world))
            : BondingGate.closed();
    paper =
        RwfBotsPaper.start(
            context,
            new RwfBotsPaper.App(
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
            "rwfbots: {} personalities, navigation follows prepared maps, traces {}",
            personalities.active().size(),
            config.traces().enabled() ? "on" : "off");
    context
        .logger()
        .info(
            "rwfbots: chat {}",
            config.chat().enabled() ? "on behind the-storm-rwfbots-chat-enabled" : "off");
  }

  private static Bodies citizens(ModuleContext context) {
    var plugin = context.plugin().getServer().getPluginManager().getPlugin("Citizens");
    if (plugin == null || !plugin.isEnabled()) {
      throw new IllegalStateException(
          "rwfbots needs the Citizens plugin for bot bodies; install it (server/plugins.json) or"
              + " disable rwfbots in config.yml");
    }
    var view = context.services().require(com.shepherdjerred.thestorm.rwf.app.MatchView.class);
    return CitizensBodies.open(
        context.plugin(),
        uuid -> {},
        new com.shepherdjerred.thestorm.rwfbots.adapter.paper.SnapshotCapture.Capabilities(
            view::noFallUntil, context.time()));
  }

  private static BondingGate flagsBondingGate(ModuleContext context, World world) {
    var base = Optional.ofNullable(System.getenv("FLAGS_URL")).filter(v -> !v.isBlank());
    var deployment =
        Optional.ofNullable(System.getenv("FLAGS_DEPLOYMENT")).filter(v -> !v.isBlank());
    if (base.isEmpty() || deployment.isEmpty()) {
      context
          .logger()
          .info("rwfbots: bonding flag bootstrap absent; bonding stays open by default");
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
          .warn("rwfbots: FLAGS_URL or FLAGS_DEPLOYMENT is unset; bots stay silent in chat");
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
          .info("rwfbots: learning flag bootstrap absent; ordinary matches stay authored");
      return LearningGate.absent();
    }
    return new FlagsLearningGate(URI.create(base.orElseThrow()), deployment.orElseThrow());
  }

  /** One of the worlds rwf runs in, as its config names it. */
  private static World rwfWorld(
      ModuleContext context, java.util.function.Function<RwfWorldName.Worlds, String> which) {
    var name = which.apply(context.loadConfig("rwf.yml", RwfWorldName.class).worlds());
    var world = context.plugin().getServer().getWorld(name);
    if (world == null) {
      throw new IllegalStateException("rwf.yml names world " + name + ", which is not loaded");
    }
    return world;
  }

  /** The Paper side while enabled, for tests. */
  Optional<RwfBotsPaper> paper() {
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
