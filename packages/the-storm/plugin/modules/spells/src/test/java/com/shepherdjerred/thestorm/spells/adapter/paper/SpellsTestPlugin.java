package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.HarmTarget;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.AuditedBlockChanges;
import com.shepherdjerred.thestorm.core.world.BlockChanges;
import com.shepherdjerred.thestorm.core.world.RareFinds;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.SpellsModule;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Objects;
import java.util.UUID;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.plugin.java.JavaPlugin;
import org.jspecify.annotations.Nullable;

/**
 * A stand-in for the real plugin that enables only spells, with the shipped {@code spells.yml}, a
 * database in {@link #directory} and a land-protection port that refuses everything at x >= 1000.
 * Not final: MockBukkit subclasses plugins.
 */
public class SpellsTestPlugin extends JavaPlugin {

  static final Component CLAIMED = Component.text("This land is claimed.");

  /** Where the test wants config and the database; set before MockBukkit loads the plugin. */
  static @Nullable Path directory;

  final Services services = new Services();

  /** Worlds the test seals; no spell may go off there. */
  final SealedWorlds sealed = new SealedWorlds();

  final SpellsModule module = new SpellsModule();
  private @Nullable StormDatabase database;

  @Override
  public void onEnable() {
    var directory = Objects.requireNonNull(SpellsTestPlugin.directory, "directory");
    try {
      Files.copy(
          Path.of(Objects.requireNonNull(System.getProperty("thestorm.spells.config"))),
          directory.resolve("spells.yml"));
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    var database = StormDatabase.open(directory.resolve("t.db"));
    this.database = database;
    services.provide(
        CatalogCommands.class, CatalogCommands.load(SpellsTestPlugin.class.getClassLoader()));
    services.provide(Protection.class, new FarClaim());
    services.provide(SealedWorlds.class, sealed);
    services.provide(RareFinds.class, new RareFinds());
    services.provide(GameCounters.class, new GameCounters(() -> Instant.EPOCH));
    services.provide(BlockChanges.class, new AuditedBlockChanges(change -> {}));
    var context =
        new ModuleContext(
            this,
            getLifecycleManager(),
            new PaperScheduler(this),
            new DirectComputePool(),
            database,
            services,
            directory,
            InstantSource.system(),
            RandomGenerator.getDefault(),
            getComponentLogger(),
            com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled());
    module.enable(context);
  }

  /** Everything at x >= 1000 is someone else's PvP-off claim; the rest is open wilderness. */
  static final class FarClaim implements Protection {

    private static Decision at(Location location) {
      return location.getX() >= 1000 ? new Decision.Denied(CLAIMED) : Decision.allowed();
    }

    @Override
    public Decision check(UUID player, ProtectedAction action, Location location) {
      return at(location);
    }

    @Override
    public Decision checkHarm(
        UUID attacker, Location attackerAt, HarmTarget target, Location victimAt) {
      return at(attackerAt).isAllowed() ? at(victimAt) : at(attackerAt);
    }

    @Override
    public boolean isPreserved(Location location) {
      return false;
    }

    @Override
    public boolean sameLand(Location a, Location b) {
      return Objects.equals(a.getWorld(), b.getWorld()) && (a.getX() >= 1000) == (b.getX() >= 1000);
    }
  }

  @Override
  public void onDisable() {
    module.disable();
    if (database != null) {
      database.close();
    }
  }
}
