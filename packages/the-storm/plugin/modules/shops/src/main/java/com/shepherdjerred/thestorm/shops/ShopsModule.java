package com.shepherdjerred.thestorm.shops;

import com.shepherdjerred.thestorm.core.livemap.LiveMapPoints;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.economy.app.CrystalRebalance;
import com.shepherdjerred.thestorm.shops.adapter.content.CatalogDirectory;
import com.shepherdjerred.thestorm.shops.adapter.db.JooqShopStatsRead;
import com.shepherdjerred.thestorm.shops.adapter.db.JooqShopStore;
import com.shepherdjerred.thestorm.shops.adapter.paper.ShopsPaper;
import com.shepherdjerred.thestorm.shops.app.ServerShops;
import com.shepherdjerred.thestorm.shops.app.ShopRegistry;
import com.shepherdjerred.thestorm.shops.app.ShopSpecialOffers;
import com.shepherdjerred.thestorm.shops.app.ShopStatsRead;
import com.shepherdjerred.thestorm.shops.app.ShutdownDrain;
import com.shepherdjerred.thestorm.shops.domain.ShopsCopy;
import com.shepherdjerred.thestorm.shops.domain.config.ShopsConfig;
import com.shepherdjerred.thestorm.shops.domain.shop.SignShop;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.jspecify.annotations.Nullable;

/**
 * Player chest shops (ChestShop-style signs on containers), admin sign shops, and the NPC catalog
 * shops. Publishes {@link ServerShops} for the npcs module.
 *
 * <p>Startup installs a fail-closed listener before asynchronously reading shops. Shutdown waits up
 * to {@link #DRAIN_TIMEOUT} for trades in flight to settle.
 */
public final class ShopsModule implements StormModule {

  /** How long shutdown waits for trades in flight before logging them for staff. */
  private static final Duration DRAIN_TIMEOUT = Duration.ofSeconds(5);

  private @Nullable ShutdownDrain drain;
  private @Nullable Cancellable liveMap;
  private @Nullable ComponentLogger logger;

  private record Loaded(
      List<SignShop> shops, long lastId, List<Long> pending, Optional<Instant> priceCutover) {}

  @Override
  public String id() {
    return "shops";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("shops.yml", ShopsConfig.class);
    var catalogs =
        CatalogDirectory.load(context.dataDirectory().resolve("shops"), ShopsPaper::isItem);
    var specialOffers = new ShopSpecialOffers();
    specialOffers.recordCatalogKeys(
        catalogs.stream()
            .flatMap(catalog -> catalog.entries().stream())
            .map(entry -> entry.itemKey())
            .toList());
    context.services().provide(ShopSpecialOffers.class, specialOffers);
    context.database().migrate(id(), ShopsModule.class.getClassLoader());
    var store = new JooqShopStore(context.database());
    context
        .services()
        .provide(com.shepherdjerred.thestorm.shops.app.ShopSignals.class, store.signals());
    var registry = ShopRegistry.loading();
    liveMap =
        LiveMapPoints.start(
            context,
            "thestorm-shops",
            ShopsCopy.livemapMarkerSetLabel(),
            () -> mapShops(context, registry));
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.capture.CaptureInspection.class)
        .register(
            "shops",
            area -> {
              if (!registry.isReady()) throw new IllegalStateException("Shops are loading");
              return registry.all().stream()
                  .filter(shop ->
                      area.contains(
                          shop.sign().world(), shop.sign().x(), shop.sign().y(), shop.sign().z()))
                  .map(shop -> Long.toString(shop.id()))
                  .sorted()
                  .collect(java.util.stream.Collectors.joining(","));
            });
    var installed =
        ShopsPaper.install(
            context,
            config,
            new ShopsPaper.State(
                registry,
                store,
                catalogs,
                new com.shepherdjerred.thestorm.shops.adapter.db.JooqTradeNoticeStore(
                    context.database())));
    context.services().provide(ServerShops.class, installed.serverShops());
    context
        .services()
        .provide(
            ShopStatsRead.class,
            new JooqShopStatsRead(context.database(), () -> closedShops(context, registry)));
    com.shepherdjerred.thestorm.shops.adapter.paper.HistoricalShopOperations.install(
        context,
        config,
        new com.shepherdjerred.thestorm.shops.adapter.paper.HistoricalShopOperations.State(
            registry, store, catalogs));
    var reset =
        new com.shepherdjerred.thestorm.shops.adapter.db.JooqPlayerReset(context.database());
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .register(
            id(),
            player ->
                reset
                    .reset(player)
                    .thenRunAsync(
                        () -> installed.forget().accept(player), context.scheduler().mainThread()));
    this.drain = installed.drain();
    this.logger = context.logger();
    var shops = store.loadShops();
    var lastId = store.lastShopId();
    var pending = store.pendingHistoricalShops();
    var priceCutover = context.services().require(CrystalRebalance.class).appliedAt();
    var _ =
        CompletableFuture.allOf(
                shops,
                lastId,
                pending,
                priceCutover,
                context
                    .services()
                    .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
                    .epochs()
                    .loaded())
            .thenApply(ignored ->
                new Loaded(shops.join(), lastId.join(), pending.join(), priceCutover.join()))
            .whenCompleteAsync(
                (loaded, failure) -> {
                  if (!context.plugin().isEnabled()) {
                    return;
                  }
                  if (failure != null) {
                    context
                        .logger()
                        .error("Shops remain guarded: stored shops could not load", failure);
                    return;
                  }
                  try {
                    registry.initialize(loaded.shops(), loaded.lastId());
                    closeInterrupted(context, registry, loaded.pending());
                    registry.publishReady();
                    installed.reconcile().accept(loaded.priceCutover());
                    context.logger().info("Indexed {} world shops", registry.all().size());
                  } catch (RuntimeException error) {
                    registry.suspend();
                    context
                        .logger()
                        .error("Shops remain guarded: startup reconciliation failed", error);
                  }
                },
                context.scheduler().mainThread());
  }

  /** Closures live only in the registry, which only the main thread may read. */
  private static CompletableFuture<Set<Long>> closedShops(
      ModuleContext context, ShopRegistry registry) {
    return CompletableFuture.supplyAsync(
        () -> {
          if (!registry.isReady()) throw new IllegalStateException("Shops are loading");
          return Set.copyOf(registry.closed().keySet());
        },
        context.scheduler().mainThread());
  }

  private static void closeInterrupted(
      ModuleContext context, ShopRegistry registry, List<Long> ids) {
    for (var id : ids) {
      registry.retainClosure(id, ShopsCopy.closedHistoricalInterrupted());
      context.logger().error("Historical shop {} has an interrupted import; it remains closed", id);
    }
  }

  private static List<LiveMapPoints.Point> mapShops(ModuleContext context, ShopRegistry registry) {
    if (!registry.isReady()) return List.of();
    var server = context.plugin().getServer();
    var points = new java.util.ArrayList<LiveMapPoints.Point>();
    for (var shop : registry.all()) {
      if (shop.item().isEmpty() || registry.closure(shop.id()).isPresent()) continue;
      var pos = shop.sign();
      var world = server.getWorld(pos.world());
      if (world == null) continue;
      var item = shop.item().orElseThrow();
      var label =
          item.bundleDeal()
              ? ShopsCopy.signBundleDeal()
              : com.shepherdjerred.thestorm.shops.domain.sign.ItemNames.signLabel(
                  item.material(), item.special());
      points.add(
          new LiveMapPoints.Point(
              Long.toString(shop.id()),
              world.getName(),
              pos.x() + 0.5,
              pos.y() + 0.5,
              pos.z() + 0.5,
              label));
    }
    return List.copyOf(points);
  }

  @Override
  public void disable() {
    if (liveMap != null) {
      liveMap.cancel();
      liveMap = null;
    }
    if (drain != null && logger != null) {
      var unsettled = drain.drain(DRAIN_TIMEOUT);
      if (unsettled > 0) {
        logger.error(
            "{} shop trades could not settle before shutdown; see shops_refund_failure", unsettled);
      }
    }
  }
}
