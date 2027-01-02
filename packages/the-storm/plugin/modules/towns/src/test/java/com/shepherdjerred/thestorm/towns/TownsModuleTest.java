package com.shepherdjerred.thestorm.towns;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.towns.adapter.paper.NamedWorlds;
import com.shepherdjerred.thestorm.towns.adapter.paper.TownsTestPlugin;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.InstantSource;
import java.util.concurrent.TimeUnit;
import java.util.random.RandomGenerator;
import org.bukkit.plugin.java.JavaPlugin;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;

/**
 * Enabling fails loudly when towns cannot be loaded, so the plugin (and with it the server) stops
 * instead of running with claims unprotected.
 */
final class TownsModuleTest {

  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/towns.yml");

  @TempDir Path directory;

  private StormDatabase database;
  private JavaPlugin plugin;

  @BeforeEach
  void start() throws Exception {
    var server = MockBukkit.mock();
    server.addSimpleWorld("world");
    server.addSimpleWorld("settlement");
    server.addSimpleWorld("rustworks");
    for (var claimable : TownsTestPlugin.SHIPPED_CLAIM_WORLDS) {
      server.addSimpleWorld(claimable);
    }
    plugin = MockBukkit.createMockPlugin();
    database = StormDatabase.open(directory.resolve("t.db"));
    Files.writeString(directory.resolve("parcels.yml"), "parcels: []\n");
    Files.copy(Path.of("src/test/resources/heritage.yml"), directory.resolve("heritage.yml"));
  }

  @AfterEach
  void stop() {
    database.close();
    MockBukkit.unmock();
  }

  private ModuleContext context() {
    return new ModuleContext(
        plugin,
        plugin.getLifecycleManager(),
        new PaperScheduler(plugin),
        new DirectComputePool(),
        database,
        new Services(),
        directory,
        InstantSource.system(),
        RandomGenerator.getDefault(),
        plugin.getComponentLogger(),
        com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled());
  }

  @Test
  void corruptStoredTownsStopTheModule() throws Exception {
    Files.copy(SHIPPED, directory.resolve("towns.yml"));
    database.migrate("towns", TownsModuleTest.class.getClassLoader());
    database
        .write(dsl -> {
          // A town nobody owns breaks the one-owner invariant.
          dsl.execute(
              "INSERT INTO towns_town (id, name, created_at) VALUES ('00000000-0000-4000-8000-00000000000a',"
                  + " 'Aegis', 0)");
          return 0;
        })
        .get(10, TimeUnit.SECONDS);

    assertThatThrownBy(() -> new TownsModule().enable(context()))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  void aWorldTheServerHasNotLoadedStopsTheModule() throws Exception {
    var config =
        Files.readString(SHIPPED)
            .replace("worlds: [world, frontier, map2, skylands]", "worlds: [atlantis]");
    Files.writeString(directory.resolve("towns.yml"), config);

    assertThatThrownBy(() -> new TownsModule().enable(context()))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("atlantis");
  }

  @Test
  void aGeneratedWorldThatStaysClosedDoesNotStopTheServer() {
    var config =
        com.shepherdjerred.thestorm.core.config.ConfigFiles.load(
            SHIPPED, com.shepherdjerred.thestorm.towns.domain.TownsConfig.class);
    var parcels =
        new com.shepherdjerred.thestorm.towns.domain.parcel.ParcelsConfig(java.util.List.of());
    var context = context();
    assertThat(plugin.getServer().unloadWorld("skylands", false)).isTrue();
    assertThatThrownBy(() -> NamedWorlds.require(context, config, parcels))
        .hasMessageContaining("skylands");

    var generated = new GeneratedWorlds();
    generated.missing("skylands");
    context.services().provide(GeneratedWorlds.class, generated);

    assertThatCode(() -> NamedWorlds.require(context, config, parcels)).doesNotThrowAnyException();
  }

  @Test
  void aParcelWorldTheServerHasNotLoadedStopsTheModule() throws Exception {
    Files.copy(SHIPPED, directory.resolve("towns.yml"));
    var parcels = Files.readString(Path.of("../../../server/owned/plugins/TheStorm/parcels.yml"));
    Files.writeString(
        directory.resolve("parcels.yml"), parcels.replace("world: world", "world: atlantis"));

    assertThatThrownBy(() -> new TownsModule().enable(context()))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("atlantis");
  }

  @Test
  void aMissingConfigStopsTheModule() {
    assertThatThrownBy(() -> new TownsModule().enable(context()))
        .isInstanceOf(RuntimeException.class);
  }

  @Test
  void aMissingHeritageCatalogStopsTheModule() throws Exception {
    Files.copy(SHIPPED, directory.resolve("towns.yml"));
    Files.delete(directory.resolve("heritage.yml"));
    assertThatThrownBy(() -> new TownsModule().enable(context()))
        .isInstanceOf(RuntimeException.class)
        .hasMessageContaining("heritage.yml");
  }
}
