package com.shepherdjerred.thestorm.skylands;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skylands.app.SkylandsAssets;
import com.shepherdjerred.thestorm.skylands.app.SkylandsWorld;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsCopy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.InstantSource;
import java.util.Map;
import java.util.UUID;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;

/** A fault in Skylands closes Skylands; the module, and so the server, still starts. */
final class SkylandsModuleTest {
  @TempDir private Path directory;

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aWorldThatCannotBeLoadedIsClosedToEverybody() throws Exception {
    var server = MockBukkit.mock();
    var plugin = MockBukkit.createMockPlugin();
    Files.writeString(
        directory.resolve("skylands.json"),
        """
        {"world": "skylands", "seed": 1731, "format": "layered-v1", "reset": 0}
        """);
    var services = new Services();
    var generated = new GeneratedWorlds();
    var entry = new WorldEntry();
    services.provide(PlayerResetRegistry.class, new PlayerResetRegistry());
    services.provide(GeneratedWorlds.class, generated);
    services.provide(WorldEntry.class, entry);
    // The generator refuses to start without its native templates.
    services.provide(SkylandsAssets.class, new SkylandsAssets(Map.of()));
    try (var database = StormDatabase.open(directory.resolve("t.db"))) {
      new SkylandsModule()
          .enable(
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
    }

    assertThat(server.getWorld("skylands")).isNull();
    assertThat(generated.isMissing("skylands")).isTrue();
    assertThat(services.find(SkylandsWorld.class)).isEmpty();
    assertThat(entry.refusal(new WorldEntry.Visitor(UUID.randomUUID(), "anyone"), "skylands"))
        .contains(new WorldEntry.Refusal(Component.text(SkylandsCopy.entryClosed()), true));
  }
}
