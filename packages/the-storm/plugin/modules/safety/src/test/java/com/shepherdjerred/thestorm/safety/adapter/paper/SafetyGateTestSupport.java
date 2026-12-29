package com.shepherdjerred.thestorm.safety.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.safety.ContentReview;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.safety.adapter.db.JooqEvidenceStore;
import com.shepherdjerred.thestorm.safety.app.SafetyConfig;
import com.shepherdjerred.thestorm.safety.app.SafetyService;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.plugin.Plugin;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Shared MockBukkit fixture helpers for Paper safety gate tests. */
final class SafetyGateTestSupport {

  static final Instant NOW = Instant.parse("2026-11-15T12:00:00Z");
  static final SafetyConfig CONFIG =
      new SafetyConfig("http://localhost:3000", "TEST", 1000, 30, 32);

  private SafetyGateTestSupport() {}

  static ModuleContext context(
      Plugin plugin, StormDatabase database, Services services, Path directory) {
    return new ModuleContext(
        plugin,
        plugin.getLifecycleManager(),
        new PaperScheduler(plugin),
        new DirectComputePool(),
        database,
        services,
        directory,
        InstantSource.fixed(NOW),
        RandomGenerator.getDefault(),
        plugin.getComponentLogger(),
        ProductAnalytics.disabled());
  }

  static SafetyService safetyService(
      JooqEvidenceStore store,
      AtomicInteger calls,
      AtomicReference<CompletableFuture<ContentReview>> response,
      BooleanSupplier enabled) {
    return new SafetyService(
        store,
        (submission, window, surrounding) -> {
          calls.incrementAndGet();
          return response.get();
        },
        new SafetyService.Policy(
            InstantSource.fixed(NOW),
            CONFIG,
            actor -> CompletableFuture.completedFuture(enabled.getAsBoolean())));
  }

  static void flush(ServerMock server, SafetyService safety, StormDatabase database) {
    for (var round = 0; round < 3; round++) {
      server.getScheduler().performTicks(1);
      safety.awaitPending().join();
      database.read(dsl -> true).join();
    }
    server.getScheduler().performTicks(1);
  }

  static List<String> drainedMessages(PlayerMock player) {
    var messages = new ArrayList<String>();
    for (var next = player.nextComponentMessage();
        next != null;
        next = player.nextComponentMessage()) {
      messages.add(PlainTextComponentSerializer.plainText().serialize(next));
    }
    return messages;
  }
}
