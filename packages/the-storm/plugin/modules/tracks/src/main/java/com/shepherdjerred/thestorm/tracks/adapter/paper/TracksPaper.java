package com.shepherdjerred.thestorm.tracks.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.economy.app.EarningTips;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.tracks.adapter.paper.ui.PerkItems;
import com.shepherdjerred.thestorm.tracks.adapter.paper.ui.PerkMenuListener;
import com.shepherdjerred.thestorm.tracks.adapter.paper.ui.PerkMenus;
import com.shepherdjerred.thestorm.tracks.domain.Explanations;
import com.shepherdjerred.thestorm.tracks.domain.TracksConfig;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.UUID;
import java.util.function.Consumer;
import org.bukkit.Server;

/**
 * Hooks the tracks into Paper: the join and quit listener and {@code /perks}. Requires the
 * economy's {@link MoneyFormatter} and core's {@link PlayerDirectory} from the services.
 */
public final class TracksPaper {

  private TracksPaper() {}

  /** Tells {@code player}, if online, that their tracks could not be loaded. Main thread. */
  public static Consumer<UUID> loadFailedNotice(Server server) {
    return player -> {
      var online = server.getPlayer(player);
      if (online != null) {
        online.sendMessage(Replies.error(Explanations.LOAD_FAILED));
      }
    };
  }

  /**
   * Registers the permissions, the listener and {@code /perks}. Returns the registered permissions,
   * which the caller unregisters on disable.
   */
  public static TracksPermissions install(
      ModuleContext context, TracksConfig config, UseCases useCases) {
    var server = context.plugin().getServer();
    var formatter = context.services().require(MoneyFormatter.class);
    var explanations = new Explanations(config, amount -> formatter.words(Money.crystals(amount)));
    // Checks every track's icon before anything is registered, so a bad icon fails cleanly.
    var items = new PerkItems(config, explanations, context.time());
    var permissions = new TracksPermissions(server.getPluginManager());
    permissions.register();
    var replies = new Replies(context.scheduler().mainThread(), context.logger());
    var presenter = new Presenter(config, explanations);
    var refusals =
        new Refusals(explanations, context.time(), context.services().require(EarningTips.class));
    var paper =
        new Paper(
            server,
            context.services().require(PlayerDirectory.class),
            replies,
            context.time(),
            config.confirmWindow(),
            refusals);
    var menus = new PerkMenus(server, useCases, items, new PerkMenus.Chat(replies, refusals));
    var commands = new PerksCommands(useCases, presenter, paper, menus);
    var plugins = server.getPluginManager();
    plugins.registerEvents(new SessionListener(useCases.sessions(), commands), context.plugin());
    plugins.registerEvents(new PerkMenuListener(menus), context.plugin());
    // Players already online (a plugin reload) never fire a join event.
    for (var player : server.getOnlinePlayers()) {
      useCases.sessions().joined(player.getUniqueId());
    }
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> commands.register(context.commands(event.registrar())));
    return permissions;
  }
}
