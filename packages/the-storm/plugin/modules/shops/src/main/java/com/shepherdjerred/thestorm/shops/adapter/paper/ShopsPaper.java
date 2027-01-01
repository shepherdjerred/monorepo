package com.shepherdjerred.thestorm.shops.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.economy.app.CrystalRebalance;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.shops.adapter.content.HistoricalShopCatalog;
import com.shepherdjerred.thestorm.shops.adapter.db.JooqShopStore;
import com.shepherdjerred.thestorm.shops.app.Background;
import com.shepherdjerred.thestorm.shops.app.CatalogTrades;
import com.shepherdjerred.thestorm.shops.app.ChestShops;
import com.shepherdjerred.thestorm.shops.app.DailyUsage;
import com.shepherdjerred.thestorm.shops.app.MainThreadPump;
import com.shepherdjerred.thestorm.shops.app.RefundJournal;
import com.shepherdjerred.thestorm.shops.app.ServerOffers;
import com.shepherdjerred.thestorm.shops.app.ServerShops;
import com.shepherdjerred.thestorm.shops.app.ShopLocks;
import com.shepherdjerred.thestorm.shops.app.ShopRegistry;
import com.shepherdjerred.thestorm.shops.app.ShopStore;
import com.shepherdjerred.thestorm.shops.app.ShopTexts;
import com.shepherdjerred.thestorm.shops.app.ShutdownDrain;
import com.shepherdjerred.thestorm.shops.app.TradeEngine;
import com.shepherdjerred.thestorm.shops.app.TradeNotices;
import com.shepherdjerred.thestorm.shops.domain.catalog.Catalog;
import com.shepherdjerred.thestorm.shops.domain.config.ShopsConfig;
import com.shepherdjerred.thestorm.shops.domain.shop.CreationRules;
import com.shepherdjerred.thestorm.shops.domain.sign.ShopSignParser;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.function.Consumer;
import org.bukkit.Material;
import org.bukkit.plugin.IllegalPluginAccessException;

/** Hooks the shops into Paper: listeners, the {@code /shop} command and the NPC shop dialogs. */
public final class ShopsPaper {

  private ShopsPaper() {}

  public record HistoricalState(
      ShopRegistry registry,
      JooqShopStore store,
      List<HistoricalShopCatalog.Entry> entries,
      java.util.Map<String, Long> completed,
      List<Catalog> catalogs) {}

  /** Restores reviewed historical shops before publishing the registry as ready. */
  public record HistoricalRestoration(
      java.util.concurrent.CompletableFuture<Void> completion, Runnable retryChangedContainers) {}

  public static HistoricalRestoration restoreHistorical(
      ModuleContext context, ShopsConfig config, HistoricalState state) {
    var plugin = context.plugin();
    var blocks =
        new ShopBlocks(
            plugin,
            state.registry(),
            containers(config.chestShops().containers()),
            context
                .services()
                .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
                .epochs());
    blocks.activatePriceCutover(
        context.services().require(CrystalRebalance.class).appliedAt().resultNow());
    var importer =
        new HistoricalShops(
            new HistoricalShops.Services(
                plugin,
                state.registry(),
                blocks,
                state.store(),
                context.services().require(Protection.class),
                new ServerOffers(state.catalogs(), state.registry())),
            new HistoricalShops.ImportRuntime(
                context.scheduler().mainThread(),
                context.time(),
                context.logger(),
                (world, x, z) -> world.getChunkAtAsync(x, z),
                context
                    .services()
                    .require(com.shepherdjerred.thestorm.core.world.ChunkTickets.class),
                state.completed()));
    plugin.getServer().getPluginManager().registerEvents(importer, plugin);
    return new HistoricalRestoration(
        importer.restore(
            state.entries().stream()
                .filter(entry -> !config.chestShops().shopsDisabledIn(entry.world()))
                .toList()),
        importer::retryChangedContainers);
  }

  /**
   * The container materials a config names, each checked against the running game.
   *
   * @throws IllegalStateException if a name is not a block
   */
  public static Set<Material> containers(List<String> names) {
    var problems = new ArrayList<String>();
    var materials = new ArrayList<Material>();
    for (var name : names) {
      var material = Material.getMaterial(name);
      if (material == null || !material.isBlock()) {
        problems.add(name);
      } else {
        materials.add(material);
      }
    }
    if (!problems.isEmpty()) {
      throw new IllegalStateException("shops.yml containers are not blocks: " + problems);
    }
    return Set.copyOf(materials);
  }

  /**
   * Whether an item key names a vanilla item or a special {@code storm:*} offer, for catalog
   * validation.
   */
  public static boolean isItem(String key) {
    return key.startsWith("storm:") || ItemTemplates.item(key).isPresent();
  }

  /**
   * What {@link #install} hands back to the module.
   *
   * @param serverShops the NPC shops, published for other modules
   * @param drain settles trades in flight when the module stops
   * @param reconcile applies the price receipt and validates the loaded world shops
   */
  public record Installed(
      ServerShops serverShops,
      ShutdownDrain drain,
      Consumer<Optional<Instant>> reconcile,
      java.util.function.Consumer<java.util.UUID> forget) {}

  /**
   * Registers everything and returns the NPC shops for other modules.
   *
   * @param state the loaded registry, catalogs and storage
   */
  public static Installed install(ModuleContext context, ShopsConfig config, State state) {
    var services = context.services();
    var plugin = context.plugin();
    var server = plugin.getServer();
    var logger = context.logger();
    var texts = new ShopTexts(services.require(MoneyFormatter.class));
    var replies = new Replies(server, context.scheduler().mainThread(), logger, texts);
    // Trades settle through the pump, so the shutdown drain can finish them on the main thread
    // once the scheduler stops taking tasks.
    var mainThread =
        new MainThreadPump(task -> {
          if (plugin.isEnabled()) {
            try {
              context.scheduler().runOnMainThread(task);
            } catch (IllegalPluginAccessException e) {
              logger.debug("Shop work left queued for the shutdown drain", e);
            }
          }
        });
    var locks = new ShopLocks();
    var sealed = services.require(com.shepherdjerred.thestorm.core.world.SealedWorlds.class);
    sealed.sessions().registerOperation(locks::trading);
    var journal = new RefundJournal(state.store(), context.time(), logger);
    var engine = new TradeEngine(services.require(Wallets.class), mainThread, journal);
    var wiring =
        new ChestShops.Wiring(
            state.registry(),
            state.store(),
            locks,
            engine,
            mainThread,
            context.time(),
            context.logger());
    var settings = config.chestShops();
    var tradeNotices = new TradeNotices(state.noticeStore());
    var _ =
        tradeNotices
            .load()
            .whenComplete((loaded, failure) -> {
              if (failure != null) {
                logger.error("Shop trade message settings could not be loaded", failure);
              }
            });
    TradeNoticeSettings.bind(
        services.require(com.shepherdjerred.thestorm.core.settings.SettingsRegistry.class),
        tradeNotices);
    var notices =
        new OwnerNoticesListener(
            server,
            state.store(),
            replies,
            new OwnerNoticesListener.Notices(tradeNotices, settings.summaryLines()));
    var blocks =
        new ShopBlocks(
            plugin,
            state.registry(),
            containers(settings.containers()),
            services
                .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
                .epochs());
    services.provide(
        com.shepherdjerred.thestorm.core.protection.ReservedContainers.class,
        new ShopReservations(state.registry()));
    services.provide(
        com.shepherdjerred.thestorm.shops.app.ShopRelocation.class,
        new ShopMoves(
            new ShopMoves.State(state.registry(), state.store(), locks),
            blocks,
            context.scheduler().mainThread(),
            new ShopMoves.Admission(server, settings.limits())));
    var chestShops =
        new ChestShops(
            wiring,
            new ChestShops.Policy(
                CreationRules.standard(settings.limits()),
                new ServerOffers(state.catalogs(), state.registry()),
                settings.clickCooldown(),
                settings.buyTaxPercent(),
                settings.sellTaxPercent(),
                settings.requireFullAmount()),
            new PaperShopEffects(
                notices,
                blocks,
                services.require(com.shepherdjerred.thestorm.core.protection.ManagedTrades.class)));
    var templates = new ItemTemplates();
    var parser = new ShopSignParser(settings.maxQuantity(), settings.adminShopLabel());
    var discovery =
        new WorldShopDiscovery(
            context,
            blocks,
            state.store(),
            new WorldShopDiscovery.Parsing(
                parser, templates, new ServerOffers(state.catalogs(), state.registry()), settings));
    var protection = services.require(Protection.class);
    var events = server.getPluginManager();
    events.registerEvents(discovery, plugin);
    ShopsPermissions.register(events);
    events.registerEvents(
        new ShopReadinessListener(state.registry(), containers(settings.containers())), plugin);
    var access = new ShopAccess();
    var capture =
        context
            .services()
            .require(com.shepherdjerred.thestorm.core.capture.CaptureInspection.class);
    capture.registerPlayer("shop.access", player -> Boolean.toString(access.enabled(player)));
    capture.registerCleanup(
        "shop-access",
        (player, value) -> {
          if (!value.equals("true") && !value.equals("false"))
            throw new IllegalArgumentException("Invalid shop-access checkpoint");
          access.restore(player, Boolean.parseBoolean(value));
          return java.util.concurrent.CompletableFuture.completedFuture(null);
        });
    events.registerEvents(
        new ShopSignListener(
            new ShopSignListener.Deps(
                parser,
                settings.adminShopLabel(),
                chestShops,
                state.registry(),
                blocks,
                templates,
                protection,
                context.scheduler(),
                settings.buyClick(),
                settings,
                services.require(Wallets.class),
                services)),
        plugin);
    events.registerEvents(
        new ShopClickListener(
            settings, chestShops, new PaperTools(blocks, templates, replies, context), access),
        plugin);
    events.registerEvents(new ShopGuardListener(locks, blocks, chestShops), plugin);
    events.registerEvents(notices, plugin);
    var usage = new DailyUsage(state.store(), context.time(), config.catalogs().zone(), mainThread);
    events.registerEvents(new CatalogUsageListener(usage, logger), plugin);
    server
        .getOnlinePlayers()
        .forEach(player ->
            Background.logFailure(
                usage.preload(player.getUniqueId()), logger, "load catalog usage"));
    var seasons = services.require(ActiveSeasons.class);
    var catalogTrades =
        new CatalogTrades(
            state.catalogs(),
            wiring,
            usage,
            new CatalogTrades.Limits(config.catalogs().maxLots(), seasons));
    // The seasonal calendar registers later and checks these events exist.
    seasons.reference("shops", catalogTrades.seasons());
    var dialogs =
        new DialogServerShops(
            catalogTrades,
            replies,
            new DialogServerShops.Controls(
                context.scheduler(),
                context.analytics(),
                sealed,
                services.require(com.shepherdjerred.thestorm.shops.app.ShopSpecialOffers.class)),
            config.catalogs().maxDistance());
    var serverShops = new ReadyServerShops(dialogs, state.registry());
    var command =
        new ShopCommand(
            new ShopCommand.Wiring(
                serverShops,
                state.registry(),
                settings.limits(),
                notices,
                blocks,
                settings.adminShopLabel(),
                access));
    context
        .lifecycle()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> command.register(context.commands(event.registrar())));
    return new Installed(
        serverShops,
        new ShutdownDrain(mainThread, locks, journal),
        cutover -> {
          blocks.activatePriceCutover(cutover);
          state.registry().observeLastId(blocks.lastWorldId());
          discovery.scanLoaded();
          chestShops.closeLoopingAdminShops();
        },
        player -> {
          state.registry().reset(player);
          usage.reset(player);
          tradeNotices.forget(player);
        });
  }

  /**
   * What the module loaded before hooking into Paper.
   *
   * @param registry every sign shop
   * @param store storage
   * @param catalogs the validated NPC catalogs
   */
  public record State(
      ShopRegistry registry,
      ShopStore store,
      List<Catalog> catalogs,
      com.shepherdjerred.thestorm.shops.app.TradeNoticeStore noticeStore) {}
}
