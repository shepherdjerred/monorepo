package com.shepherdjerred.thestorm.chat;

import com.shepherdjerred.thestorm.chat.adapter.db.JooqChatStore;
import com.shepherdjerred.thestorm.chat.adapter.paper.ChatCommands;
import com.shepherdjerred.thestorm.chat.adapter.paper.ChatListener;
import com.shepherdjerred.thestorm.chat.adapter.paper.MuteCommands;
import com.shepherdjerred.thestorm.chat.adapter.paper.PaperChatOutput;
import com.shepherdjerred.thestorm.chat.adapter.paper.PrivateCommands;
import com.shepherdjerred.thestorm.chat.app.ChannelRegistry;
import com.shepherdjerred.thestorm.chat.app.ChatConfig;
import com.shepherdjerred.thestorm.chat.app.ChatExtensions;
import com.shepherdjerred.thestorm.chat.app.ChatService;
import com.shepherdjerred.thestorm.chat.app.GlobalChat;
import com.shepherdjerred.thestorm.chat.app.GlobalChatHub;
import com.shepherdjerred.thestorm.chat.app.PrefixRegistry;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import org.bukkit.entity.Player;

/**
 * Chat channels (Global, War, Staff, Town, and a match's Team and Dead), private messages, emotes,
 * ignores and staff mutes; replaces VentureChat. Publishes {@link GlobalChat} for bridges, {@link
 * ChannelRegistry} (memberships, routers, taps) and {@link PrefixRegistry} for the towns, tracks
 * and match modules, and {@link com.shepherdjerred.thestorm.chat.app.NpcChat} for bots.
 */
public final class ChatModule implements StormModule {
  private com.shepherdjerred.thestorm.core.schedule.@org.jspecify.annotations.Nullable Cancellable
      identityRefresh;

  @Override
  public String id() {
    return "chat";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("chat.yml", ChatConfig.class);
    var logger = context.logger();
    context.database().migrate(id(), getClass().getClassLoader());

    var store =
        new JooqChatStore(
            context.database(),
            error -> logger.error("Saving chat state failed", error),
            context.time());
    var extensions = new ChatExtensions();
    var service = new ChatService(config, store, context.time(), extensions);
    var identities =
        new com.shepherdjerred.thestorm.chat.app.IdentityService(
            new com.shepherdjerred.thestorm.chat.adapter.db.JooqIdentityStore(context.database()));
    service.identities(identities::effective);
    service.storedIdentities(identities::identity);
    var reset = new com.shepherdjerred.thestorm.chat.adapter.db.JooqPlayerReset(context.database());
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(
            id(),
            player ->
                service
                    .resetPlayer(player, () -> reset.reset(player, context.time().instant()))
                    .thenRun(() -> identities.forget(player)));
    context
        .services()
        .provide(com.shepherdjerred.thestorm.chat.app.IdentityService.class, identities);
    var nicknames = new com.shepherdjerred.thestorm.chat.adapter.paper.ChatNicknames(identities);
    context.services().provide(com.shepherdjerred.thestorm.core.players.Nicknames.class, nicknames);
    context
        .plugin()
        .getServer()
        .getServicesManager()
        .register(
            com.shepherdjerred.thestorm.core.players.Nicknames.class,
            nicknames,
            context.plugin(),
            org.bukkit.plugin.ServicePriority.Normal);
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.chat.app.MessagingPolicy.class,
            new com.shepherdjerred.thestorm.chat.app.MessagingPolicy() {
              @Override
              public com.shepherdjerred.thestorm.core.result.Result<String, String> letter(
                  Attempt attempt) {
                return service.letter(attempt);
              }

              @Override
              public com.shepherdjerred.thestorm.core.result.Result<BatchVerdict, String>
                  letterToMany(BatchAttempt attempt) {
                return service.letterToMany(attempt);
              }

              @Override
              public void delivered(java.util.UUID sender, String text) {
                service.letterDelivered(sender, text);
              }
            });
    var identityCommands =
        new com.shepherdjerred.thestorm.chat.adapter.paper.IdentityCommands(context, identities);
    context.services().provide(ChatService.class, service);
    com.shepherdjerred.thestorm.chat.adapter.paper.ChatSettings.bind(
        context,
        service,
        identities,
        context
            .services()
            .require(com.shepherdjerred.thestorm.core.settings.SettingsRegistry.class));
    var server = context.plugin().getServer();
    var output = new PaperChatOutput(context, service);
    var hub =
        new GlobalChatHub(
            service,
            output,
            context.time(),
            error -> logger.error("A Global chat listener failed", error));

    context.services().provide(GlobalChat.class, hub);
    context.services().provide(ChannelRegistry.class, extensions);
    context.services().provide(PrefixRegistry.class, extensions);
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.chat.app.NpcChat.class,
            new com.shepherdjerred.thestorm.chat.adapter.paper.PaperNpcChat(service, output));

    server.getPluginManager().registerEvents(new ChatListener(service, hub), context.plugin());
    server
        .getPluginManager()
        .registerEvents(
            new com.shepherdjerred.thestorm.chat.adapter.paper.ApprovedChatListener(
                service, hub, output),
            context.plugin());
    context
        .services()
        .find(com.shepherdjerred.thestorm.core.safety.ContentSafety.class)
        .ifPresent(safety ->
            com.shepherdjerred.thestorm.chat.adapter.paper.SafetyChatRoutes.install(
                safety, service, context));
    var ignores = new com.shepherdjerred.thestorm.chat.adapter.paper.ChatIgnores(service, server);
    server.getPluginManager().registerEvents(ignores, context.plugin());
    server.getPluginManager().registerEvents(identityCommands, context.plugin());
    identityRefresh =
        context
            .scheduler()
            .repeatOnMainThread(
                java.time.Duration.ofSeconds(5),
                java.time.Duration.ofSeconds(5),
                () -> {
                  ignores.refresh();
                  if (identities.ready())
                    server.getOnlinePlayers().forEach(identityCommands::apply);
                });
    context
        .services()
        .provide(com.shepherdjerred.thestorm.core.players.IgnoreLookup.class, ignores);
    context
        .services()
        .provide(
            com.shepherdjerred.thestorm.core.players.MuteLookup.class,
            player -> service.activeMute(player).isPresent());
    var chatCommands =
        new ChatCommands(
            service,
            hub,
            output,
            new ChatCommands.Directory(
                server,
                context
                    .services()
                    .require(com.shepherdjerred.thestorm.core.players.PlayerDirectory.class),
                context.scheduler().mainThread(),
                logger));
    var hostPresence =
        context
            .services()
            .find(com.shepherdjerred.thestorm.core.players.HostPresence.class)
            .orElseGet(com.shepherdjerred.thestorm.core.players.HostPresence::new);
    var privateCommands =
        new PrivateCommands(
            service,
            output,
            server,
            new com.shepherdjerred.thestorm.chat.adapter.paper.RecipientSuggestions(
                server,
                hostPresence,
                new com.shepherdjerred.thestorm.core.players.PlayerNameSuggestions(
                    server,
                    context
                        .services()
                        .find(com.shepherdjerred.thestorm.core.players.Friends.class))));
    var muteCommands = new MuteCommands(service, server);
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> {
              chatCommands.register(context.commands(event.registrar()));
              privateCommands.register(context.commands(event.registrar()));
              muteCommands.register(context.commands(event.registrar()));
              identityCommands.register(context.commands(event.registrar()));
            });
    var _ =
        service
            .load()
            .thenCompose(ignored -> identities.load())
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) {
                    logger.error("Loading chat state failed; stopping the server", failure);
                    server.shutdown();
                    return;
                  }
                  server.getOnlinePlayers().forEach(Player::updateCommands);
                  server.getOnlinePlayers().forEach(identityCommands::apply);
                },
                context.scheduler().mainThread());
  }

  @Override
  public void disable() {
    if (identityRefresh != null) identityRefresh.cancel();
  }
}
