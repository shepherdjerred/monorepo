package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.HarmTarget;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.AuditedBlockChanges;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.skygear.app.SkygearStore;
import com.shepherdjerred.thestorm.skygear.domain.GearConfig;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import io.papermc.paper.entity.TeleportFlag;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.Component;
import org.bukkit.Chunk;
import org.bukkit.FluidCollisionMode;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.WorldCreator;
import org.bukkit.event.player.PlayerTeleportEvent.TeleportCause;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;
import org.bukkit.util.BoundingBox;
import org.bukkit.util.RayTraceResult;
import org.bukkit.util.Vector;
import org.jspecify.annotations.Nullable;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.block.BlockMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.Coordinate;
import org.mockbukkit.mockbukkit.world.WorldMock;

/** A mock server with the shipped numbers, a hand-moved clock and storage in memory. */
final class Harness implements AutoCloseable {

  final ServerMock server = MockBukkit.mock();
  final Plugin plugin = MockBukkit.createMockPlugin("TheStorm");
  final WorldMock skylands = world("skylands");
  final WorldMock world = world("world");
  final GearConfig config =
      ConfigFiles.load(
          Path.of("../../../server/owned/plugins/TheStorm/skygear.json"), GearConfig.class);
  final Clock clock = new Clock();
  final Land land = new Land();
  final SealedWorlds sealed = new SealedWorlds();
  final Set<UUID> inArena = new HashSet<>();
  final Set<Location> landmarks = new HashSet<>();
  final AuditedBlockChanges changes = new AuditedBlockChanges(change -> {});
  final Random random = new Random(11);
  final Main main = new Main();
  final MemoryStore store = new MemoryStore();
  final GearItems items = new GearItems(config, random);
  final GearRuntime runtime =
      new GearRuntime(
          new GearRuntime.Host(server, main, clock, plugin.getComponentLogger()),
          new GearRuntime.Land(
              land, sealed, inArena::contains, at -> landmarks.contains(at.toBlockLocation())),
          config,
          new ActionBarChannel(clock, _ -> true));

  private WorldMock world(String name) {
    var made = new Sky(name);
    server.addWorld(made);
    return made;
  }

  PlayerMock player(String name) {
    var player = new Body(server, name);
    server.addPlayer(player);
    player.setGameMode(GameMode.SURVIVAL);
    return player;
  }

  /** Leaves no free slot, not even for armour: the mock would otherwise put items there. */
  static void fill(PlayerMock player) {
    var inventory = player.getInventory();
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      inventory.setItem(slot, ItemStack.of(Material.DIRT, 64));
    }
  }

  /** How many of {@code kind} are in {@code inventory}. */
  int count(Inventory inventory, GearKind kind) {
    var total = 0;
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      if (items.is(inventory.getItem(slot), kind)) {
        total += Objects.requireNonNull(inventory.getItem(slot)).getAmount();
      }
    }
    return total;
  }

  @Override
  public void close() {
    MockBukkit.unmock();
  }

  /** A mock world with what MockBukkit leaves out: ray traces, chunk loading, passable blocks. */
  static final class Sky extends WorldMock {
    private static final double STEP = 0.05;

    private final Map<Coordinate, BlockMock> blocks = new HashMap<>();

    Sky(String name) {
      super(new WorldCreator(name));
    }

    @Override
    public BlockMock getBlockAt(Coordinate at) {
      return blocks.computeIfAbsent(
          at,
          place -> {
            var plain = super.createBlock(place);
            return new Cube(plain.getType(), plain.getLocation());
          });
    }

    @Override
    public CompletableFuture<Chunk> getChunkAtAsync(
        int x, int z, boolean generate, boolean urgent) {
      loadChunk(x, z);
      return CompletableFuture.completedFuture(getChunkAt(x, z));
    }

    @Override
    public @Nullable RayTraceResult rayTraceBlocks(
        Location start,
        Vector direction,
        double reach,
        FluidCollisionMode fluids,
        boolean ignorePassable) {
      var step = direction.clone().normalize().multiply(STEP);
      var point = start.toVector();
      for (var gone = 0.0; gone <= reach; gone += STEP) {
        var block = getBlockAt(point.getBlockX(), point.getBlockY(), point.getBlockZ());
        if (!block.isPassable()) {
          var hit = BoundingBox.of(block).rayTrace(start.toVector(), direction, reach);
          return hit == null
              ? null
              : new RayTraceResult(hit.getHitPosition(), block, hit.getHitBlockFace());
        }
        point.add(step);
      }
      return null;
    }
  }

  private static final class Cube extends BlockMock {
    Cube(Material type, Location location) {
      super(type, location);
    }

    @Override
    public boolean isPassable() {
      return !getType().isSolid();
    }
  }

  /** A mock player with item cooldowns by group and async teleports, which the mock leaves out. */
  static final class Body extends PlayerMock {
    final Map<Key, Integer> cooldowns = new HashMap<>();

    Body(ServerMock server, String name) {
      super(server, name);
    }

    @Override
    public CompletableFuture<Boolean> teleportAsync(
        Location to, TeleportCause cause, TeleportFlag... flags) {
      return CompletableFuture.completedFuture(teleport(to, cause));
    }

    @Override
    public void setCooldown(Key group, int ticks) {
      cooldowns.put(group, ticks);
    }

    @Override
    public int getCooldown(Key group) {
      return cooldowns.getOrDefault(group, 0);
    }
  }

  static final class Clock implements InstantSource {
    private Instant now = Instant.parse("2027-01-01T12:00:00Z");

    @Override
    public Instant instant() {
      return now;
    }

    void advance(Duration duration) {
      now = now.plus(duration);
    }
  }

  /** Main-thread callbacks wait until the test settles them, like a real tick. */
  static final class Main implements Scheduler {
    private final ArrayDeque<Runnable> waiting = new ArrayDeque<>();

    @Override
    public void runOnMainThread(Runnable task) {
      waiting.add(task);
    }

    @Override
    public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
      throw new AssertionError("nothing is scheduled later");
    }

    @Override
    public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
      throw new AssertionError("tests tick by hand");
    }

    @Override
    public Executor mainThread() {
      return waiting::add;
    }

    void settle() {
      for (var next = waiting.poll(); next != null; next = waiting.poll()) {
        next.run();
      }
    }
  }

  /** Land where only residents may build: everything at z of 1000 and beyond. */
  static final class Land implements Protection {
    final Set<UUID> residents = new HashSet<>();

    @Override
    public Decision check(UUID player, ProtectedAction action, Location location) {
      return location.getZ() < 1000 || residents.contains(player)
          ? Decision.allowed()
          : new Decision.Denied(Component.text("This land belongs to Aegis."));
    }

    @Override
    public Decision checkHarm(
        UUID attacker, Location attackerAt, HarmTarget target, Location victimAt) {
      return Decision.allowed();
    }

    @Override
    public boolean sameLand(Location a, Location b) {
      return true;
    }

    @Override
    public boolean isPreserved(Location location) {
      return false;
    }
  }

  /** The database in memory. */
  static final class MemoryStore implements SkygearStore {
    final Map<UUID, Kept> deployments = new LinkedHashMap<>();
    final Map<UUID, Traveller> travellers = new LinkedHashMap<>();
    boolean broken;

    private CompletableFuture<Void> done(Runnable write) {
      if (broken) {
        return CompletableFuture.failedFuture(new IllegalStateException("disk full"));
      }
      write.run();
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<List<Kept>> deployments() {
      return CompletableFuture.completedFuture(List.copyOf(deployments.values()));
    }

    @Override
    public CompletableFuture<Void> keep(Kept kept) {
      return done(() -> deployments.put(kept.deployment().id(), kept));
    }

    @Override
    public CompletableFuture<Void> forget(UUID deployment) {
      return done(() -> deployments.remove(deployment));
    }

    @Override
    public CompletableFuture<List<Traveller>> travellers() {
      return CompletableFuture.completedFuture(List.copyOf(travellers.values()));
    }

    @Override
    public CompletableFuture<Void> save(Traveller traveller) {
      return done(() -> travellers.put(traveller.player(), traveller));
    }

    @Override
    public CompletableFuture<Void> reset(UUID player) {
      return done(() -> {
        travellers.remove(player);
        deployments.values().removeIf(kept -> kept.deployment().owner().equals(player));
      });
    }
  }
}
