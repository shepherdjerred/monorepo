package com.shepherdjerred.thestorm.skytravel;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.InstantSource;
import java.util.random.RandomGenerator;
import org.bukkit.event.player.PlayerInteractEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

/** The beacons belong to the first Skylands only. */
final class SkytravelModuleTest {
  private static final Path SHIPPED =
      Path.of("../../../server/owned/plugins/TheStorm/skytravel.json");

  @TempDir private Path directory;
  private ServerMock server;
  private final GeneratedWorlds generated = new GeneratedWorlds();

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aReplacedSkylandsHasNoBeacons() throws Exception {
    server.addSimpleWorld("skylands");
    generated.loaded(
        "skylands", new GeneratedWorlds.Generation("isles-v1-1", false, new java.util.UUID(0, 2)));
    assertInert();
  }

  @Test
  void aClosedSkylandsHasNoBeacons() throws Exception {
    generated.missing("skylands");
    assertInert();
  }

  /** The module enables, listens to nothing and still answers a player's reset. */
  private void assertInert() throws Exception {
    Files.copy(SHIPPED, directory.resolve("skytravel.json"));
    var plugin = MockBukkit.createMockPlugin();
    var services = new Services();
    services.provide(GeneratedWorlds.class, generated);
    services.provide(PlayerResetRegistry.class, new PlayerResetRegistry());
    var module = new SkytravelModule();
    try (var database = StormDatabase.open(directory.resolve("t.db"))) {
      module.enable(
          new ModuleContext(
              plugin,
              plugin.getLifecycleManager(),
              new PaperScheduler(plugin),
              new DirectComputePool(),
              database,
              services,
              directory,
              InstantSource.system(),
              RandomGenerator.getDefault(),
              plugin.getComponentLogger(),
              ProductAnalytics.disabled()));
      assertThat(PlayerInteractEvent.getHandlerList().getRegisteredListeners()).isEmpty();
      module.disable();
    }
  }
}
