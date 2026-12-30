package com.shepherdjerred.thestorm.messages;

import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.hud.TabFrameOwner;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.updates.UpdateMailFeed;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.messages.adapter.grim.HostTabList;
import com.shepherdjerred.thestorm.messages.adapter.grim.SystemChatListener;
import com.shepherdjerred.thestorm.messages.adapter.paper.Announcer;
import com.shepherdjerred.thestorm.messages.adapter.paper.ClientShortcuts;
import com.shepherdjerred.thestorm.messages.adapter.paper.ClientTabList;
import com.shepherdjerred.thestorm.messages.adapter.paper.ClientVersions;
import com.shepherdjerred.thestorm.messages.adapter.paper.CommandBlocklistListener;
import com.shepherdjerred.thestorm.messages.adapter.paper.DeathMessageListener;
import com.shepherdjerred.thestorm.messages.adapter.paper.ForumPaper;
import com.shepherdjerred.thestorm.messages.adapter.paper.GamesMenu;
import com.shepherdjerred.thestorm.messages.adapter.paper.ListCommand;
import com.shepherdjerred.thestorm.messages.adapter.paper.MiniText;
import com.shepherdjerred.thestorm.messages.adapter.paper.MotdCommand;
import com.shepherdjerred.thestorm.messages.adapter.paper.MotdListener;
import com.shepherdjerred.thestorm.messages.adapter.paper.PaperGameAnnouncements;
import com.shepherdjerred.thestorm.messages.adapter.paper.PlayerPresentation;
import com.shepherdjerred.thestorm.messages.adapter.paper.PreferenceStore;
import com.shepherdjerred.thestorm.messages.adapter.paper.PublicQueryListener;
import com.shepherdjerred.thestorm.messages.adapter.paper.RegistryChecks;
import com.shepherdjerred.thestorm.messages.adapter.paper.ServerInfoCommands;
import com.shepherdjerred.thestorm.messages.adapter.paper.ServerLinkCommands;
import com.shepherdjerred.thestorm.messages.adapter.paper.TabFrame;
import com.shepherdjerred.thestorm.messages.adapter.paper.ToggleCommands;
import com.shepherdjerred.thestorm.messages.adapter.paper.WhatsNewCommand;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncementRollout;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import com.shepherdjerred.thestorm.messages.config.DeathCatalogConfig;
import com.shepherdjerred.thestorm.messages.config.MessagesConfig;
import com.shepherdjerred.thestorm.messages.config.PublicQueryContract;
import com.shepherdjerred.thestorm.messages.config.UpdatesConfig;
import com.shepherdjerred.thestorm.messages.domain.Channel;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import com.shepherdjerred.thestorm.messages.domain.ReleaseFeed;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.bukkit.ServerLinks;
import org.bukkit.event.Listener;
import org.jspecify.annotations.Nullable;

/**
 * The Storm's voice: joke death messages with death-spam hiding, the rotating server-list MOTD, the
 * join MOTD and {@code /motd}, Pause-menu server links, tips and ads, the tab list, {@code
 * /plugins} and {@code /version}, and a blocklist for commands that reveal server internals.
 * Successor to stServerMessages.
 *
 * <p>Publishes {@link GameAnnouncements}, the server-wide minigame announcements rwf and arena
 * make, so it is enabled before them.
 */
public final class MessagesModule implements StormModule {

  /** The actor for server-wide flag decisions. */
  private static final UUID SYSTEM_ACTOR = new UUID(0L, 0L);

  private final List<Cancellable> announcers = new ArrayList<>();
  private final List<Runnable> subscriptions = new ArrayList<>();
  private final List<ServerLinks.ServerLink> registeredLinks = new ArrayList<>();
  private @Nullable ServerLinks serverLinks;

  @Override
  public String id() {
    return "messages";
  }

  @Override
  public void enable(ModuleContext context) {
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .stateless(id());
    var config = context.loadConfig("messages.yml", MessagesConfig.class);
    var updates = context.loadConfig("updates.json", UpdatesConfig.class).toFeed();
    context
        .services()
        .provide(
            UpdateMailFeed.class,
            today ->
                updates
                    .latestFreshMail(today)
                    .map(r -> new UpdateMailFeed.UpdateLetter(r.letterId(), r.mail().body())));
    RegistryChecks.requireEveryDamageTypeMapped();
    var deathCatalog =
        DeathCatalogConfig.combine(
            DeathCatalogConfig.FILES.stream()
                .map(file -> context.loadConfig(file, DeathCatalogConfig.class))
                .toList());
    RegistryChecks.requireEntityTypes(deathCatalog.mobTypes());

    var deaths = config.deaths();
    var commands = config.commands();
    var catalog = context.services().require(CatalogCommands.class).catalog();
    var joinMotd =
        MiniText.parseAll(config.joinMotd(), "joinMotd").stream()
            .map(line -> HouseStyle.info(MessagesCopy.labelTheStorm(), line))
            .toList();
    var hostPresence = context.services().find(HostPresence.class).orElseGet(HostPresence::new);
    var tab =
        new TabFrame(
            MiniText.parse(config.tab().header(), "tab.header"),
            MiniText.parse(config.tab().footer(), "tab.footer"),
            id ->
                context
                    .services()
                    .find(TabFrameOwner.class)
                    .filter(game -> game.owns(id))
                    .isPresent());
    var server = context.plugin().getServer();
    var seasonal =
        new SeasonalPresence(lines -> {
          var today = ReleaseFeed.pacificDate(context.time().instant());
          var updateTab =
              updates.latestFreshTab(today).map(r -> MiniText.parse(r.tabLine(), "updates.tab"));
          for (var player : server.getOnlinePlayers()) {
            if (Humans.isHuman(player)) tab.show(player, lines, updateTab);
          }
        });
    context.services().provide(SeasonalPresence.class, seasonal);
    var discovery = new com.shepherdjerred.thestorm.core.status.GameDiscovery();
    context
        .services()
        .provide(com.shepherdjerred.thestorm.core.status.GameDiscovery.class, discovery);
    var gamesMenu = new GamesMenu(context.plugin(), discovery, context.scheduler());
    register(
        context,
        gamesMenu,
        new PublicQueryListener(
            PublicQueryContract.load().queryIdentity(),
            context.plugin().getServer().getOnlinePlayers(),
            context
                .services()
                .require(com.shepherdjerred.thestorm.core.status.PublicGameDirectory.class),
            hostPresence),
        new DeathMessageListener(
            deathCatalog,
            deaths.spam().limiter(),
            new DeathMessageListener.Sources(
                context.random(),
                context.time(),
                context
                    .services()
                    .require(com.shepherdjerred.thestorm.core.players.NpcNames.class)),
            new DeathMessageListener.Survival(
                context.services().require(SealedWorlds.class),
                player ->
                    context
                        .services()
                        .find(ArenaSessions.class)
                        .map(arena -> arena.contains(player))
                        .orElse(false))),
        new MotdListener(
            config.motd().stream()
                .map(motd ->
                    new MotdListener.Lines(
                        MiniText.parse(motd.top(), "motd top"),
                        MiniText.parse(motd.bottom(), "motd bottom")))
                .toList(),
            hostPresence,
            () -> seasonal.current().map(SeasonalPresence.Lines::motd),
            () ->
                updates
                    .latestFreshMotd(ReleaseFeed.pacificDate(context.time().instant()))
                    .map(r -> MiniText.parse(r.motdLine(), "updates.motd"))),
        new PlayerPresentation(
            joinMotd,
            config.firstJoinMessage(),
            seasonal,
            () -> updates.latestFreshJoin(ReleaseFeed.pacificDate(context.time().instant()))),
        new CommandBlocklistListener(
            commands.blocklist(ServerInfoCommands.labels(catalog)),
            commands.staffBypassPermission(),
            MiniText.parse(commands.blockedMessage(), "commands.blockedMessage")));

    registerServerLinks(context.plugin().getServer().getServerLinks(), config.serverLinks());
    var forum =
        ForumPaper.install(
            context,
            () ->
                updates
                    .latestFreshJoin(ReleaseFeed.pacificDate(context.time().instant()))
                    .isPresent());
    forum.ifPresent(link -> subscriptions.add(link::close));
    announcers.add(
        ClientTabList.start(
            context,
            tab,
            new ClientTabList.Sources(
                seasonal,
                forum,
                () ->
                    updates
                        .latestFreshTab(ReleaseFeed.pacificDate(context.time().instant()))
                        .map(r -> MiniText.parse(r.tabLine(), "updates.tab")))));

    var preferences = new PreferenceStore(context.plugin());
    if (context.plugin().getServer().getPluginManager().isPluginEnabled("GrimAC")) {
      subscriptions.add(SystemChatListener.register());
      subscriptions.add(HostTabList.register(context.plugin(), context.scheduler(), hostPresence));
    }
    var audience =
        new Announcer.Audience(context.plugin().getServer(), preferences, context.random());
    var baseTips =
        MiniText.parseAll(config.announcements().tips().messages(), "announcements.tips");
    schedule(
        context,
        config.announcements().tips(),
        new Announcer(
            Channel.TIPS,
            MessagesCopy.labelTips(),
            () -> {
              var extra =
                  MiniText.parseAll(
                      updates.activeTips(ReleaseFeed.pacificDate(context.time().instant())),
                      "updates.tips");
              if (extra.isEmpty()) return baseTips;
              var combined =
                  new ArrayList<net.kyori.adventure.text.Component>(baseTips.size() + extra.size());
              combined.addAll(baseTips);
              combined.addAll(extra);
              return combined;
            },
            audience));
    var ads = config.announcements().ads();
    if (!ads.messages().isEmpty()) {
      schedule(
          context,
          ads,
          new Announcer(
              Channel.ADS,
              MessagesCopy.labelAds(),
              MiniText.parseAll(ads.messages(), "announcements.ads"),
              audience));
    }

    context
        .services()
        .provide(
            GameAnnouncements.class,
            new PaperGameAnnouncements(
                new PaperGameAnnouncements.Audience(
                    context.plugin().getServer(), preferences, context.scheduler(), context.time()),
                rollout(context),
                context.logger()));

    var announced =
        ads.messages().isEmpty() ? Set.of(Channel.TIPS, Channel.GAMES) : Set.of(Channel.values());
    var toggles = new ToggleCommands(preferences, announced);
    com.shepherdjerred.thestorm.messages.adapter.paper.AnnouncementSettings.bind(
        context
            .services()
            .require(com.shepherdjerred.thestorm.core.settings.SettingsRegistry.class),
        context.plugin().getServer(),
        preferences,
        announced);
    var motdCommand = new MotdCommand(joinMotd, seasonal, updates::latest);
    var whatsNewCommand = new WhatsNewCommand(updates);
    var listCommand = new ListCommand(context.plugin().getServer(), hostPresence);
    var linkCommands = new ServerLinkCommands(config.serverLinks());
    var shortcuts = new ClientShortcuts(context);
    var serverInfo =
        new ServerInfoCommands(
            server, ClientVersions.installed(server.getPluginManager()), config.versionLinks());
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> {
              var registrar = context.commands(event.registrar());
              gamesMenu.register(registrar);
              toggles.register(registrar);
              motdCommand.register(registrar);
              whatsNewCommand.register(registrar);
              forum.ifPresent(link -> link.register(registrar));
              listCommand.register(registrar);
              linkCommands.register(registrar);
              shortcuts.register(registrar);
              serverInfo.register(registrar);
            });
  }

  /**
   * The server-wide game announcement flag, read through the shared {@link ManagedGameplay} for the
   * system actor without blocking. A provider outage keeps the declared default (on).
   */
  private static GameAnnouncementRollout rollout(ModuleContext context) {
    var gameplay = context.services().require(ManagedGameplay.class);
    return () ->
        gameplay.enabledOrDefault(
            ManagedGameplay.GAME_ANNOUNCEMENTS,
            SYSTEM_ACTOR,
            true,
            failure ->
                context
                    .logger()
                    .warn(
                        "Flag provider unavailable for {}; retaining default true",
                        ManagedGameplay.GAME_ANNOUNCEMENTS));
  }

  @Override
  public void disable() {
    clearServerLinks();
    subscriptions.forEach(Runnable::run);
    subscriptions.clear();
    announcers.forEach(Cancellable::cancel);
    announcers.clear();
  }

  void registerServerLinks(ServerLinks target, List<MessagesConfig.ServerLink> links) {
    clearServerLinks();
    serverLinks = target;
    for (var link : links) {
      registeredLinks.add(
          target.addLink(MiniText.parse(link.label(), "serverLinks.label"), link.uri()));
    }
  }

  void clearServerLinks() {
    if (serverLinks != null) {
      registeredLinks.forEach(serverLinks::removeLink);
      registeredLinks.clear();
      serverLinks = null;
    }
  }

  private void schedule(
      ModuleContext context, MessagesConfig.Announcer settings, Announcer announcer) {
    announcers.add(
        context
            .scheduler()
            .repeatOnMainThread(settings.interval(), settings.interval(), announcer));
  }

  private static void register(ModuleContext context, Listener... listeners) {
    var plugin = context.plugin();
    for (var listener : listeners) {
      plugin.getServer().getPluginManager().registerEvents(listener, plugin);
    }
  }
}
