package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.world.app.SimulationState;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.IntSupplier;
import java.util.function.Supplier;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.entity.SpawnCategory;
import org.jspecify.annotations.Nullable;

/**
 * Main-thread server health sampler capturing TPS, MSPT percentiles, JVM heap, active bots/games,
 * Windmill Altar weather/moon phase, and per-world health metrics every 60 seconds.
 */
public final class ServerHealthSampler {

  private static final long BYTES_PER_MIB = 1024L * 1024L;
  private static final long TICKS_PER_DAY = 24_000L;
  private static final long MOON_PHASES = 8L;
  private static final double NANOS_PER_MS = 1_000_000.0;

  private final Server server;
  private final StatsPaperPorts ports;
  private final IntSupplier activeRwfMatches;
  private final Supplier<Optional<SimulationState.SimulationSnapshot>> simulation;
  private final AtomicReference<StatsWire.@Nullable ServerHealthSnapshot> latest =
      new AtomicReference<>();

  public ServerHealthSampler(
      Server server,
      StatsPaperPorts ports,
      IntSupplier activeRwfMatches,
      Supplier<Optional<SimulationState.SimulationSnapshot>> simulation) {
    this.server = server;
    this.ports = ports;
    this.activeRwfMatches = activeRwfMatches;
    this.simulation = simulation;
  }

  /** Samples health and the survival simulation level, when that module published one. */
  public static ServerHealthSampler of(
      Server server, StatsPaperPorts ports, StatsSignalListener signals, Services services) {
    return new ServerHealthSampler(
        server,
        ports,
        signals::activeRwfMatches,
        () -> services.find(SimulationState.class).map(SimulationState::current));
  }

  /** Captures a fresh main-thread health snapshot and caches it as the latest sample. */
  public StatsWire.ServerHealthSnapshot sample() {
    var snapshot = capture();
    latest.set(snapshot);
    return snapshot;
  }

  /** Returns the most recently sampled health snapshot, capturing one if none exists yet. */
  public StatsWire.ServerHealthSnapshot latestOrCapture() {
    var cached = latest.get();
    return cached != null ? cached : sample();
  }

  private StatsWire.ServerHealthSnapshot capture() {
    var tps = readTps();
    var mspt = readMspt();
    var runtime = Runtime.getRuntime();
    int heapUsedMb = toMib(Math.max(0L, runtime.totalMemory() - runtime.freeMemory()));
    long rawMax = runtime.maxMemory();
    int heapMaxMb =
        Math.max(heapUsedMb, toMib(rawMax == Long.MAX_VALUE ? runtime.totalMemory() : rawMax));
    int activeBots = countActiveBots();
    int activeMatches = Math.max(0, activeRwfMatches.getAsInt());
    int activeArenas =
        Math.max(0, ports.arenaPresence().map(ArenaPresence::activeArenaCount).orElse(0));

    var overworld = resolveOverworld();
    boolean raining = overworld != null && overworld.hasStorm();
    boolean thundering = overworld != null && overworld.isThundering();
    int moonPhase =
        overworld == null
            ? 0
            : (int) Math.floorMod(overworld.getFullTime() / TICKS_PER_DAY, MOON_PHASES);

    var worlds = captureWorlds();
    var applied = simulation.get();
    return new StatsWire.ServerHealthSnapshot(
        tps[0],
        tps[1],
        tps[2],
        mspt.avg(),
        mspt.p95(),
        mspt.max(),
        heapUsedMb,
        heapMaxMb,
        activeBots,
        activeMatches,
        activeArenas,
        raining,
        thundering,
        moonPhase,
        worlds,
        applied.map(SimulationState.SimulationSnapshot::level).orElse(null),
        applied.map(SimulationState.SimulationSnapshot::simulationDistance).orElse(null),
        applied.map(SimulationState.SimulationSnapshot::monsterCap).orElse(null),
        applied.map(SimulationState.SimulationSnapshot::animalCap).orElse(null));
  }

  private double[] readTps() {
    double[] raw;
    try {
      raw = server.getTPS();
    } catch (RuntimeException unsupported) {
      // MockBukkit may not implement getTPS().
      raw = new double[0];
    }
    if (raw.length >= 3) {
      return new double[] {clampTps(raw[0]), clampTps(raw[1]), clampTps(raw[2])};
    }
    return new double[] {20.0, 20.0, 20.0};
  }

  private double readAverageTickTime() {
    try {
      return clampMs(server.getAverageTickTime());
    } catch (RuntimeException unsupported) {
      // MockBukkit may not implement getAverageTickTime().
      return 0.0;
    }
  }

  private MsptStats readMspt() {
    double avg = readAverageTickTime();
    try {
      var tickTimes = server.getTickTimes();
      return computeTickPercentiles(tickTimes, avg);
    } catch (RuntimeException ignored) {
      return new MsptStats(avg, avg, avg, avg);
    }
  }

  /** Tick times over the last 100 ticks, with the median, for the metrics endpoint. */
  MsptStats tickTimes() {
    return readMspt();
  }

  static MsptStats computeTickPercentiles(long[] tickTimesNanos, double avgMs) {
    double[] positiveMs = new double[tickTimesNanos.length];
    int count = 0;
    for (long nanos : tickTimesNanos) {
      if (nanos > 0L) {
        positiveMs[count++] = nanos / NANOS_PER_MS;
      }
    }
    if (count == 0) {
      return new MsptStats(avgMs, avgMs, avgMs, avgMs);
    }
    Arrays.sort(positiveMs, 0, count);
    int p50Index = Math.min(count - 1, Math.max(0, (int) Math.ceil(0.5 * count) - 1));
    int p95Index = Math.min(count - 1, Math.max(0, (int) Math.ceil(0.95 * count) - 1));
    return new MsptStats(
        avgMs,
        clampMs(positiveMs[p50Index]),
        clampMs(positiveMs[p95Index]),
        clampMs(positiveMs[count - 1]));
  }

  private int countActiveBots() {
    var botIds = new HashSet<UUID>();
    for (var online : server.getOnlinePlayers()) {
      if (!Humans.isHuman(online)) {
        botIds.add(online.getUniqueId());
      }
    }
    for (var world : server.getWorlds()) {
      for (var player : world.getPlayers()) {
        if (!Humans.isHuman(player)) {
          botIds.add(player.getUniqueId());
        }
      }
    }
    return botIds.size();
  }

  private @Nullable World resolveOverworld() {
    var primary = server.getWorld("world");
    if (primary != null) {
      return primary;
    }
    var worlds = server.getWorlds();
    return worlds.isEmpty() ? null : worlds.getFirst();
  }

  private List<StatsWire.WorldHealthSnapshot> captureWorlds() {
    var list = new ArrayList<StatsWire.WorldHealthSnapshot>();
    for (var world : server.getWorlds()) {
      int humanPlayers = 0;
      for (var player : world.getPlayers()) {
        if (Humans.isHuman(player)) {
          humanPlayers++;
        }
      }
      var load = worldLoad(world);
      list.add(
          new StatsWire.WorldHealthSnapshot(
              world.getName(),
              humanPlayers,
              load.chunks(),
              entityCountOf(world),
              Math.floorMod(world.getTime(), TICKS_PER_DAY),
              world.hasStorm(),
              world.isThundering(),
              load.distance(),
              load.monsters(),
              load.animals()));
    }
    return List.copyOf(list);
  }

  private record WorldLoad(
      int chunks,
      @Nullable Integer distance,
      @Nullable Integer monsters,
      @Nullable Integer animals) {}

  /**
   * Loaded chunks and Paper's simulation getters. A test server that has not implemented a later
   * call keeps the values read before it threw.
   */
  private static WorldLoad worldLoad(World world) {
    var chunks = 0;
    Integer distance = null;
    Integer monsters = null;
    Integer animals = null;
    try {
      chunks = Math.max(0, world.getLoadedChunks().length);
      distance = world.getSimulationDistance();
      monsters = world.getSpawnLimit(SpawnCategory.MONSTER);
      animals = world.getSpawnLimit(SpawnCategory.ANIMAL);
    } catch (RuntimeException unsupported) {
      return new WorldLoad(chunks, distance, monsters, animals);
    }
    return new WorldLoad(chunks, distance, monsters, animals);
  }

  private static int entityCountOf(World world) {
    try {
      return Math.max(0, world.getEntityCount());
    } catch (RuntimeException ignored) {
      try {
        return Math.max(0, world.getEntities().size());
      } catch (RuntimeException ignoredAgain) {
        return 0;
      }
    }
  }

  private static double clampTps(double value) {
    if (!Double.isFinite(value)) {
      return 20.0;
    }
    return roundTwoDecimals(Math.clamp(value, 0.0, 20.0));
  }

  private static double clampMs(double value) {
    if (!Double.isFinite(value) || value < 0.0) {
      return 0.0;
    }
    return roundTwoDecimals(value);
  }

  private static double roundTwoDecimals(double value) {
    return Math.round(value * 100.0) / 100.0;
  }

  private static int toMib(long bytes) {
    return (int) Math.min(Integer.MAX_VALUE, bytes / BYTES_PER_MIB);
  }

  record MsptStats(double avg, double p50, double p95, double max) {}
}
