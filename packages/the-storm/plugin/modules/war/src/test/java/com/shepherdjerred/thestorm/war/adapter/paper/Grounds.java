package com.shepherdjerred.thestorm.war.adapter.paper;

import com.destroystokyo.paper.event.block.BlockDestroyEvent;
import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGenerator;
import org.bukkit.Chunk;
import org.bukkit.ChunkSnapshot;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.BlockState;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.plugin.Plugin;
import org.bukkit.util.RayTraceResult;
import org.bukkit.util.Vector;
import org.jspecify.annotations.Nullable;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.block.BlockMock;
import org.mockbukkit.mockbukkit.world.ChunkMock;
import org.mockbukkit.mockbukkit.world.Coordinate;
import org.mockbukkit.mockbukkit.world.WorldMock;

/** A mock server with a flat world for tests to fight over. */
final class Grounds implements AutoCloseable {

  static final int Y = 5;

  /** MockBukkit loads no chunks on request; here every chunk is there already. */
  private static final class LoadedWorld extends WorldMock {
    /** Low, because the mock keeps an object for every block. */
    private static final int HEIGHT = 48;

    private static final int GRASS = 4;

    private final Map<Coordinate, BlockMock> solid = new HashMap<>();

    private LoadedWorld() {
      super(Material.GRASS_BLOCK, HEIGHT, GRASS);
    }

    @Override
    public CompletableFuture<Chunk> getChunkAtAsync(int x, int z) {
      return CompletableFuture.completedFuture(getChunkAt(x, z));
    }

    @Override
    public BlockMock getBlockAt(Coordinate at) {
      return solid.computeIfAbsent(
          at,
          missing ->
              new SolidBlock(
                  missing.y <= GRASS ? Material.GRASS_BLOCK : Material.AIR,
                  new Location(this, missing.x, missing.y, missing.z)));
    }

    /** There is nothing in the way on flat ground. */
    @Override
    public @Nullable RayTraceResult rayTraceBlocks(
        Location start,
        Vector direction,
        double far,
        FluidCollisionMode fluids,
        boolean solidOnly) {
      return null;
    }

    @Override
    public ChunkMock getChunkAt(int x, int z) {
      return new BareChunk(this, x, z);
    }

    @Override
    public boolean addPluginChunkTicket(int x, int z, Plugin plugin) {
      return true;
    }

    @Override
    public boolean removePluginChunkTicket(int x, int z, Plugin plugin) {
      return true;
    }
  }

  /** MockBukkit does not know what can be walked through; here whatever is not solid can. */
  private static final class SolidBlock extends BlockMock {
    private SolidBlock(Material material, Location at) {
      super(material, at);
    }

    /** A copy, as on a server; MockBukkit's own moves the block when somebody adds to it. */
    @Override
    public Location getLocation() {
      return super.getLocation().clone();
    }

    @Override
    public boolean isPassable() {
      return !getType().isSolid();
    }
  }

  /**
   * MockBukkit cannot list a chunk's chests and signs, or leave out its light; here none has any.
   */
  private static final class BareChunk extends ChunkMock {
    private BareChunk(World world, int x, int z) {
      super(world, x, z);
    }

    @Override
    public BlockState[] getTileEntities(boolean useSnapshot) {
      return new BlockState[0];
    }

    @Override
    public ChunkSnapshot getChunkSnapshot(
        boolean heights, boolean biomes, boolean climate, boolean light) {
      return super.getChunkSnapshot(heights, biomes, climate);
    }
  }

  final ServerMock server = MockBukkit.mock();
  final WorldMock world = new LoadedWorld();
  final ChunkTickets tickets;
  final ModuleContext context;
  private final StormDatabase database;

  Grounds(Path directory) {
    world.setName("world");
    server.addWorld(world);
    var plugin = MockBukkit.createMockPlugin("TheStorm");
    database = StormDatabase.open(directory.resolve("t.db"));
    var services = new Services();
    tickets = new ChunkTickets(plugin);
    services.provide(ChunkTickets.class, tickets);
    services.provide(SealedWorlds.class, new SealedWorlds());
    context =
        new ModuleContext(
            plugin,
            plugin.getLifecycleManager(),
            new PaperScheduler(plugin),
            new DirectComputePool(),
            database,
            services,
            directory,
            InstantSource.fixed(Instant.EPOCH),
            RandomGenerator.getDefault(),
            plugin.getComponentLogger(),
            ProductAnalytics.disabled());
  }

  @Override
  public void close() {
    database.close();
    MockBukkit.unmock();
  }

  /** Whether what hangs on a dug block at {@code x} drops. */
  boolean drops(int x) {
    var torch = world.getBlockAt(x, Y, 3);
    var air = Material.AIR.createBlockData();
    var event = new BlockDestroyEvent(torch, air, air, 0, true);
    event.callEvent();
    return event.willDrop();
  }

  /** Whether water may run east from {@code x}; the ground ends at 63. */
  boolean flows(int x) {
    var from = world.getBlockAt(x, Y, 8);
    var event = new BlockFromToEvent(from, world.getBlockAt(x + 1, Y, 8));
    server.getPluginManager().callEvent(event);
    return !event.isCancelled();
  }

  /** Whether an explosion hurts {@code victim}. */
  static boolean hurts(LivingEntity victim) {
    var before = victim.getHealth();
    victim.setNoDamageTicks(0);
    victim.damage(1, DamageSource.builder(DamageType.EXPLOSION).build());
    return victim.getHealth() < before;
  }
}
