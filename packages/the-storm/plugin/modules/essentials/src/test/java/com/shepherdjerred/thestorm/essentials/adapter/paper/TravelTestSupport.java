package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.shepherdjerred.thestorm.essentials.testing.PaperHarness.messages;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.players.VisitPasses;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.SpawnArrivals;
import com.shepherdjerred.thestorm.core.world.TravelIntents;
import com.shepherdjerred.thestorm.economy.app.EarningTips;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqBackStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqTeleportAttemptStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqTeleportUsageStore;
import com.shepherdjerred.thestorm.essentials.app.GuardRegistry;
import com.shepherdjerred.thestorm.essentials.app.TeleportPayments;
import com.shepherdjerred.thestorm.essentials.domain.config.EssentialsConfig;
import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import com.shepherdjerred.thestorm.essentials.domain.teleport.DailyFreeSpawn;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPrice;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPricer;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPrices;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportPricing;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportRamp;
import com.shepherdjerred.thestorm.essentials.testing.AllowAllProtection;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Shared MockBukkit fixture helpers for teleport flow tests. */
final class TravelTestSupport {

  private static final Path PRODUCTION_CONFIG =
      Path.of("../../../server/owned/plugins/TheStorm/essentials.yml");

  private TravelTestSupport() {}

  static PaperRuntime runtime(PaperHarness harness) {
    var plugin = harness.server.getPluginManager().getPlugin("TheStorm");
    return new PaperRuntime(
        harness.server,
        new PaperScheduler(plugin),
        harness.clock,
        plugin.getComponentLogger(),
        ProductAnalytics.disabled());
  }

  static TeleportPricing productionPricing() throws IOException {
    var config =
        StrictYaml.parse(
                PRODUCTION_CONFIG.toString(),
                Files.readString(PRODUCTION_CONFIG),
                EssentialsConfig.class)
            .fold(
                value -> value,
                error -> {
                  throw new AssertionError(error);
                });
    return config.teleports().pricing();
  }

  static TeleportPricing flatPricing(int price, Duration cooldown) {
    var each = new TeleportPrice(price, cooldown);
    return new TeleportPricing(
        new TeleportPrices(each, each, each, each, each, each),
        Duration.ofDays(7),
        DailyFreeSpawn.NONE,
        new TeleportRamp(Duration.ofMinutes(20), 10, 50));
  }

  static TeleportPayments payments(
      PaperHarness harness, FakeWallets wallets, TeleportPricing pricing) {
    return new TeleportPayments(
        new TeleportPricer(pricing),
        new TeleportPayments.Stores(
            new JooqTeleportUsageStore(harness.database),
            new JooqTeleportAttemptStore(harness.database)),
        wallets,
        harness.clock);
  }

  static TeleportFlow.Services openServices(
      PaperRuntime runtime,
      PaperHarness harness,
      TeleportPayments payments,
      SpawnArrivals arrivals) {
    var unused = new Position("unused", 0, 64, 0, 0, 0);
    return new TeleportFlow.Services(
        payments,
        new GuardRegistry(),
        new AllowAllProtection(),
        new BackRecorder(runtime, new JooqBackStore(harness.database), 5, harness.sealed),
        harness.sealed,
        harness.exits,
        arrivals,
        unused,
        unused,
        new VisitPasses(),
        new TravelIntents(InstantSource.system()),
        new EarningTips(InstantSource.system()));
  }

  static List<String> waitForMessage(PaperHarness harness, PlayerMock player, String needle) {
    var seen = new ArrayList<String>();
    harness.until(() -> {
      seen.addAll(messages(player));
      return seen.stream().anyMatch(line -> line.contains(needle));
    });
    return seen;
  }
}
