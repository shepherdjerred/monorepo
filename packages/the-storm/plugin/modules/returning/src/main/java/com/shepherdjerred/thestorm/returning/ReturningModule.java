package com.shepherdjerred.thestorm.returning;

import com.shepherdjerred.thestorm.core.expansion.ExpansionSettings;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.mail.app.Letters;
import com.shepherdjerred.thestorm.returning.adapter.db.JooqLegacyGrants;
import com.shepherdjerred.thestorm.returning.adapter.db.JooqWelcomes;
import com.shepherdjerred.thestorm.returning.adapter.files.BundledRoster;
import com.shepherdjerred.thestorm.returning.adapter.paper.LegacyCommands;
import com.shepherdjerred.thestorm.returning.adapter.paper.ReturningPermissions;
import com.shepherdjerred.thestorm.returning.adapter.paper.ReturningWelcome;
import com.shepherdjerred.thestorm.returning.app.LegacyNameRead;
import com.shepherdjerred.thestorm.returning.app.LegacyPlayers;
import com.shepherdjerred.thestorm.returning.app.LegacyRegistry;
import com.shepherdjerred.thestorm.returning.app.RosterNames;
import com.shepherdjerred.thestorm.returning.domain.ReturningConfig;
import com.shepherdjerred.thestorm.towns.app.HeritageRead;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.concurrent.CompletionException;
import org.jspecify.annotations.Nullable;

/**
 * Knows which players are legacy (OG): on the bundled archive roster or granted by staff. Publishes
 * {@link LegacyPlayers} for other modules and the staff {@code /legacy} command, and welcomes each
 * legacy player back once, in chat and by letter. Reads {@code returning.yml}.
 */
public final class ReturningModule implements StormModule {

  private @Nullable ReturningPermissions permissions;

  @Override
  public String id() {
    return "returning";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("returning.yml", ReturningConfig.class);
    context.database().migrate(id(), ReturningModule.class.getClassLoader());
    var roster = BundledRoster.load();
    var store = new JooqLegacyGrants(context.database());
    LegacyRegistry registry;
    try {
      // Grants are loaded once, before any player joins, so lookups stay in memory.
      registry = new LegacyRegistry(roster, store, store.all().join());
    } catch (CompletionException failure) {
      var cause = failure.getCause();
      throw new IllegalStateException(
          "legacy grants were not read", cause == null ? failure : cause);
    }
    context.services().provide(LegacyPlayers.class, registry);
    context.services().provide(LegacyNameRead.class, new RosterNames(roster));
    var welcomes = new JooqWelcomes(context.database());
    // Legacy status is staff-asserted identity, not progress: /reset keeps it, like the archive
    // roster itself. A reset account starts over, so only its welcome back is forgotten.
    context.services().require(PlayerResetRegistry.class).register(id(), welcomes::reset);
    var settings = context.services().require(ExpansionSettings.class);
    var welcome =
        new ReturningWelcome(
            context,
            new ReturningWelcome.Ports(
                registry,
                welcomes,
                context.services().require(Letters.class),
                new Letters.Limits(
                    settings.letterLength(),
                    settings.letterIntervalSeconds(),
                    settings.inboxLimit()),
                context.services().require(HeritageRead.class),
                context.services().require(ManagedGameplay.class)),
            config);
    context.plugin().getServer().getPluginManager().registerEvents(welcome, context.plugin());

    var registered = new ReturningPermissions(context.plugin().getServer().getPluginManager());
    registered.register();
    permissions = registered;
    var commands =
        new LegacyCommands(context, registry, context.services().require(PlayerDirectory.class));
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
    context
        .logger()
        .info(
            "Loaded the legacy roster: {} archived players and {} staff grants",
            roster.size(),
            registry.grantCount());
  }

  @Override
  public void disable() {
    var registered = permissions;
    if (registered != null) {
      registered.unregister();
      permissions = null;
    }
  }
}
