package com.shepherdjerred.thestorm.discord;

import com.shepherdjerred.thestorm.chat.app.ChatAuthor;
import com.shepherdjerred.thestorm.chat.app.ChatChannel;
import com.shepherdjerred.thestorm.chat.app.ChatLine;
import com.shepherdjerred.thestorm.chat.app.GlobalChat;
import com.shepherdjerred.thestorm.chat.app.MessagingPolicy;
import com.shepherdjerred.thestorm.chat.app.Subscription;
import com.shepherdjerred.thestorm.core.expansion.ExpansionSettings;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.metrics.DependencyHealth;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.discord.adapter.db.JooqDiscordLinkRead;
import com.shepherdjerred.thestorm.discord.adapter.db.JooqHostWelcomeStore;
import com.shepherdjerred.thestorm.discord.adapter.db.JooqLinkStore;
import com.shepherdjerred.thestorm.discord.adapter.discord.JdaBridge;
import com.shepherdjerred.thestorm.discord.adapter.http.HttpWelcomeClient;
import com.shepherdjerred.thestorm.discord.adapter.paper.DiscordMail;
import com.shepherdjerred.thestorm.discord.adapter.paper.HostPresenceListener;
import com.shepherdjerred.thestorm.discord.adapter.paper.HostProfileResolver;
import com.shepherdjerred.thestorm.discord.adapter.paper.LinkCommands;
import com.shepherdjerred.thestorm.discord.adapter.paper.PaperOnlinePlayers;
import com.shepherdjerred.thestorm.discord.adapter.paper.ServerEventsListener;
import com.shepherdjerred.thestorm.discord.adapter.paper.TownMilestonePosts;
import com.shepherdjerred.thestorm.discord.adapter.paper.VanillaPlainText;
import com.shepherdjerred.thestorm.discord.app.DiscordConfig;
import com.shepherdjerred.thestorm.discord.app.DiscordLinkRead;
import com.shepherdjerred.thestorm.discord.app.DiscordReadCommands;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.discord.app.HostPresenceConfig;
import com.shepherdjerred.thestorm.discord.app.HostPresenceService;
import com.shepherdjerred.thestorm.discord.app.Links;
import com.shepherdjerred.thestorm.discord.domain.DiscordCopy;
import com.shepherdjerred.thestorm.discord.domain.DiscordCredentials;
import com.shepherdjerred.thestorm.discord.domain.PendingLinks;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.PlayerLeaderboard;
import com.shepherdjerred.thestorm.mail.app.Letters;
import com.shepherdjerred.thestorm.towns.app.TownMilestones;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Function;
import org.jspecify.annotations.Nullable;

/**
 * The Discord bridge (replaces DiscordSRV): Global chat both ways, join, leave, death and
 * advancement posts, online and restart posts, a live status line, the {@code /list}, {@code
 * /status}, {@code /baltop}, {@code /towns} and {@code /mail} commands plus any a module adds, and
 * town foundings and claim milestones. Needs the chat, economy, mail and towns modules. Other
 * modules post through the {@link DiscordRelay} service: tickets, quest and skill milestones, and
 * Search and Destroy and Mob Arena lobbies and results (lobby posts may ping the roles in {@code
 * lobbyPing}).
 *
 * <p>Players link their Discord account with {@code /link} in Discord and {@code /discord link
 * <code>} in game, and may then ask for their own minigame results by direct message.
 *
 * <p>The bot token and channel id come from environment variables named in {@code discord.yml};
 * without them the module refuses to start.
 */
public final class DiscordModule implements StormModule {

  /** Chat channels relayed from in-game players to Discord. Town and Staff remain private. */
  static final Set<ChatChannel> RELAYED_CHANNELS =
      Set.of(ChatChannel.GLOBAL, ChatChannel.WAR, ChatChannel.TEAM, ChatChannel.DEAD);

  /** How long a {@code /link} code can be typed in game. */
  static final Duration LINK_CODE_LIFETIME = Duration.ofMinutes(10);

  private final Function<String, Optional<String>> environment;
  private @Nullable Running running;

  /** Reads credentials from the process environment. */
  public DiscordModule() {
    this(name -> Optional.ofNullable(System.getenv(name)));
  }

  /** Reads credentials through {@code environment}, for tests. */
  public DiscordModule(Function<String, Optional<String>> environment) {
    this.environment = environment;
  }

  @Override
  public String id() {
    return "discord";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("discord.yml", DiscordConfig.class);
    var credentials = credentials(config, environment);
    var chat = context.services().require(GlobalChat.class);
    var server = context.plugin().getServer();

    context.database().migrate(id(), getClass().getClassLoader());
    var links =
        new Links(
            new JooqLinkStore(context.database()),
            new PendingLinks(LINK_CODE_LIFETIME),
            context.time(),
            context.random());
    com.shepherdjerred.thestorm.discord.app.DiscordSettings.bind(
        context
            .services()
            .require(com.shepherdjerred.thestorm.core.settings.SettingsRegistry.class),
        links);
    var welcomeStore = new JooqHostWelcomeStore(context.database());
    var linksLoaded = links.load();
    var _ =
        linksLoaded.whenComplete((loaded, failure) -> {
          if (failure != null) {
            context.logger().error("Could not load Discord links", failure);
          }
        });
    var bridge = new JdaBridge(context.logger());
    var onlinePlayers = new PaperOnlinePlayers(server);
    var relay =
        new DiscordRelay(
            config,
            bridge,
            new DiscordRelay.Game(chat, context.scheduler(), onlinePlayers, context.time()),
            links);
    context.services().provide(DiscordRelay.class, relay);
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.core.moderation.StaffWarningAlerts.class,
            relay::onStaffWarning);
    context.services().provide(DiscordLinkRead.class, new JooqDiscordLinkRead(context.database()));
    context
        .services()
        .find(com.shepherdjerred.thestorm.core.safety.ContentSafety.class)
        .ifPresent(relay::contentSafety);
    var sealed = context.services().require(SealedWorlds.class);
    var subscription = chat.subscribe(RELAYED_CHANNELS, guardingHidden(relay::onChatLine));
    var text = new VanillaPlainText(server.getClass().getClassLoader());
    var townDirectory = context.services().require(TownRead.class);
    var commands =
        new DiscordReadCommands(
            new DiscordReadCommands.Ports(
                context.services().require(PlayerLeaderboard.class),
                context.services().require(MoneyFormatter.class),
                townDirectory,
                context.scheduler(),
                PlayerNames.from(context),
                context.services().require(PlayerDirectory.class)),
            relay,
            context.logger());
    server
        .getPluginManager()
        .registerEvents(new ServerEventsListener(relay, text, sealed), context.plugin());
    var towns =
        context
            .services()
            .require(TownMilestones.class)
            .subscribe(
                new TownMilestonePosts(relay, server, townDirectory, context.logger())::accept);
    var mail =
        context
            .services()
            .require(com.shepherdjerred.thestorm.mail.app.MailNotices.class)
            .subscribe(recipient -> {
              try {
                relay.notifyPlayer(
                    recipient,
                    com.shepherdjerred.thestorm.discord.app.DmCategory.MAIL,
                    DiscordCopy.mailNewMailDm());
              } catch (RuntimeException failure) {
                context.logger().error("Could not send Discord mail notice", failure);
              }
            });
    var linkCommands =
        new LinkCommands(
            links, config.inviteUrl(), context.scheduler().mainThread(), context.logger());
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> linkCommands.register(context.commands(event.registrar())));
    var settings = context.services().require(ExpansionSettings.class);
    var gameplay = context.services().require(ManagedGameplay.class);
    relay.addCommand(
        new DiscordMail(
                new DiscordMail.Ports(
                    context.services().require(Letters.class),
                    new Letters.Limits(
                        settings.letterLength(),
                        settings.letterIntervalSeconds(),
                        settings.inboxLimit()),
                    gameplay,
                    context.services().require(MessagingPolicy.class),
                    context.services().require(PlayerDirectory.class)),
                new DiscordMail.Side(
                    server,
                    context.scheduler().mainThread(),
                    context.time(),
                    context.random(),
                    context.logger()))
            .command());
    var hostConfig = config.hostPresence();
    @Nullable HttpWelcomeClient welcomeClient = null;
    @Nullable HostPresenceService hostService = null;
    @Nullable Subscription hostChatSubscription = null;
    if (hostConfig.enabled()) {
      var brainToken = brainToken(hostConfig, environment);
      welcomeClient =
          new HttpWelcomeClient(
              java.net.URI.create(hostConfig.brainBaseUrl()),
              brainToken,
              hostConfig.brainTimeout());
      var hostPresence = context.services().find(HostPresence.class).orElseGet(HostPresence::new);
      hostService =
          new HostPresenceService(
              hostConfig,
              config.owner(),
              new HostPresenceService.Ports(
                  hostPresence, welcomeStore, welcomeClient, bridge, chat, context.logger()),
              new HostPresenceService.Game() {
                @Override
                public boolean isPlayerOnline(java.util.UUID playerId) {
                  return server.getPlayer(playerId) != null;
                }

                @Override
                public List<String> visibleHumanNames() {
                  return onlinePlayers.names();
                }

                @Override
                public com.shepherdjerred.thestorm.core.schedule.Scheduler scheduler() {
                  return context.scheduler();
                }

                @Override
                public java.time.InstantSource time() {
                  return context.time();
                }

                @Override
                public java.util.random.RandomGenerator random() {
                  return context.random();
                }

                @Override
                public java.util.concurrent.CompletableFuture<Boolean> flagEnabled(
                    java.util.UUID actor) {
                  return gameplay.enabled(ManagedGameplay.HOST_PRESENCE, actor);
                }
              });
      server
          .getPluginManager()
          .registerEvents(new HostPresenceListener(hostService), context.plugin());
      hostChatSubscription = chat.subscribe(guardingHidden(hostService::onChatLine));
      hostService.start();
      HostProfileResolver.fetchAsync(server, hostConfig, hostService::updateSkin, context.logger());
    }
    var activeHostService = hostService;
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(
            id(),
            player ->
                links
                    .unlink(player)
                    .thenCompose(ignored -> welcomeStore.reset(player))
                    .thenRun(() -> {
                      if (activeHostService != null) {
                        activeHostService.forget(player);
                      }
                    }));
    var roles =
        new com.shepherdjerred.thestorm.discord.adapter.discord.DiscordRoleMirror(
            config.roles(),
            new com.shepherdjerred.thestorm.discord.adapter.discord.DiscordRoleMirror.Sources(
                links,
                linksLoaded,
                context.services().require(com.shepherdjerred.thestorm.towns.app.TownRoles.class),
                net.luckperms.api.LuckPermsProvider.get()),
            new com.shepherdjerred.thestorm.discord.adapter.db.JooqManagedRoles(context.database()),
            new com.shepherdjerred.thestorm.discord.adapter.discord.DiscordRoleMirror.Reports(
                context.logger(),
                DependencyHealth.of(
                    context,
                    DependencyHealth.Dependency.DISCORD_ROLES,
                    DependencyHealth.Tolerance.NONE)));
    bridge.start(credentials, relay, new JdaBridge.Handlers(commands, links, hostService, roles));
    running =
        new Running(
            bridge,
            relay,
            subscription,
            towns,
            mail,
            roles,
            hostService,
            hostChatSubscription,
            welcomeClient);
  }

  @Override
  public void disable() {
    var current = running;
    running = null;
    if (current != null) {
      // Discord stops reaching the game first; then the goodbye; then the connection closes.
      if (current.hostService() != null) {
        current.hostService().stop();
      }
      if (current.hostChatSubscription() != null) {
        current.hostChatSubscription().cancel();
      }
      if (current.welcomeClient() != null) {
        current.welcomeClient().close();
      }
      current.relay().stopRelaying();
      current.subscription().cancel();
      current.towns().close();
      current.mail().cancel();
      current.roles().close();
      current.bridge().stop(current.relay().stopMessage());
    }
  }

  /** Drops lines sent by vanished players while allowing visible players in every world. */
  static Consumer<ChatLine> guardingHidden(Consumer<ChatLine> relay) {
    return line -> {
      if (!(line.author() instanceof ChatAuthor.InGame(var id, var _)
          && PlayerVisibility.hidden(id))) {
        relay.accept(line);
      }
    };
  }

  /** The credentials, or a startup failure naming every missing variable (never a value). */
  static DiscordCredentials credentials(
      DiscordConfig config, Function<String, Optional<String>> environment) {
    return switch (DiscordCredentials.resolve(
        config.tokenEnv(), config.channelEnv(), environment)) {
      case Result.Ok<DiscordCredentials, List<String>>(var value) -> value;
      case Result.Err<DiscordCredentials, List<String>>(var problems) ->
          throw new IllegalStateException(
              "The discord module cannot start: "
                  + String.join("; ", problems)
                  + ". Wire the secrets or switch the module off in config.yml.");
    };
  }

  static String brainToken(
      HostPresenceConfig config, Function<String, Optional<String>> environment) {
    return environment
        .apply(config.brainBearerTokenEnv())
        .map(String::trim)
        .filter(value -> !value.isEmpty())
        .orElseThrow(() ->
            new IllegalStateException(
                "The discord hostPresence feature cannot start: "
                    + config.brainBearerTokenEnv()
                    + " is not set. Wire the secret or set hostPresence.enabled: false in"
                    + " discord.yml."));
  }

  private record Running(
      JdaBridge bridge,
      DiscordRelay relay,
      Subscription subscription,
      TownMilestones.Subscription towns,
      com.shepherdjerred.thestorm.core.schedule.Cancellable mail,
      com.shepherdjerred.thestorm.discord.adapter.discord.DiscordRoleMirror roles,
      @Nullable HostPresenceService hostService,
      @Nullable Subscription hostChatSubscription,
      @Nullable HttpWelcomeClient welcomeClient) {}
}
