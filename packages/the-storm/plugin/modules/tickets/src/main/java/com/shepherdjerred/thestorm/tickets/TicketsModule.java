package com.shepherdjerred.thestorm.tickets;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.tickets.adapter.db.JooqPlayerReset;
import com.shepherdjerred.thestorm.tickets.adapter.db.JooqSupportTicketLinks;
import com.shepherdjerred.thestorm.tickets.adapter.db.JooqTicketStore;
import com.shepherdjerred.thestorm.tickets.adapter.db.SupportTicketAuthority;
import com.shepherdjerred.thestorm.tickets.adapter.discord.TicketDiscordCommand;
import com.shepherdjerred.thestorm.tickets.adapter.discord.TicketDiscordPosts;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketRuntime;
import com.shepherdjerred.thestorm.tickets.adapter.paper.TicketCommands;
import com.shepherdjerred.thestorm.tickets.adapter.paper.TicketRuntime;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketWriter;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import com.shepherdjerred.thestorm.tickets.app.TicketEvent;
import com.shepherdjerred.thestorm.tickets.app.TicketService;
import com.shepherdjerred.thestorm.tickets.app.TicketStore;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.Optional;
import java.util.function.Consumer;
import org.jspecify.annotations.Nullable;

/**
 * Player report tickets and the staff queue. Publishes {@link TicketService} for the agent module
 * and staff tooling. Filed, escalated, reopened and triaged tickets reach the owner by Discord
 * direct message when that module is on, and stay in-game when it is off.
 */
public final class TicketsModule implements StormModule {
  private final JooqPlayerReset.RetainedDecisions retainedDecisions;
  private @Nullable SupportTicketRuntime support;

  public TicketsModule(JooqPlayerReset.RetainedDecisions retainedDecisions) {
    this.retainedDecisions = retainedDecisions;
  }

  @Override
  public String id() {
    return "tickets";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("tickets.yml", TicketConfig.class);
    context.database().migrate(id(), getClass().getClassLoader());
    var links = new JooqSupportTicketLinks(context.database());
    var players = context.services().require(PlayerDirectory.class);
    var names = PlayerNames.from(context);
    var service = new TicketService(selectStore(context, config, links, names), context.time());
    posts(context, players).ifPresent(service::addListener);
    var runtime =
        new TicketRuntime(context.plugin().getServer(), context.scheduler(), context.logger());
    var commands = new TicketCommands(service, names, config, runtime);
    context.services().provide(TicketService.class, service);
    context.services().provide(SupportTicketLinks.class, links);
    context
        .services()
        .find(DiscordRelay.class)
        .ifPresent(relay ->
            relay.addCommand(new TicketDiscordCommand(service, context.logger()).command()));

    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
  }

  private TicketStore selectStore(
      ModuleContext context, TicketConfig config, SupportTicketLinks links, PlayerNames names) {
    var reset = new JooqPlayerReset(context.database());
    var resets = context.services().require(PlayerResetRegistry.class);
    var scope = SupportTicketAuthority.writer(context.database(), config.serverId()).join();
    if (scope.isEmpty()) {
      resets.register(id(), reset::reset);
      return new JooqTicketStore(context.database(), config.serverId());
    }
    var writer = scope.orElseThrow();
    var settings =
        SupportTicketRuntime.Settings.from(
            writer, config, name -> Optional.ofNullable(System.getenv(name)));
    var runtime = SupportTicketRuntime.open(settings, links, names);
    support = runtime;
    resets.register(
        id(), player -> reset.resetRetained(runtime.reset(), player, retainedDecisions));
    context.services().provide(SupportTicketWriter.class, writer);
    return runtime.store();
  }

  @Override
  public void disable() {
    var runtime = support;
    if (runtime != null) {
      support = null;
      runtime.close();
    }
  }

  private Optional<Consumer<TicketEvent>> posts(ModuleContext context, PlayerDirectory players) {
    return context
        .services()
        .find(DiscordRelay.class)
        .map(relay -> new TicketDiscordPosts(relay, players, context.logger()))
        .map(posts -> (Consumer<TicketEvent>) posts::post);
  }
}
