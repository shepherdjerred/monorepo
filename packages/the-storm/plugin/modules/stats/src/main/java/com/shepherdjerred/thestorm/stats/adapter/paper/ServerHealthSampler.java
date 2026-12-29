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
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.IntSupplier;
import java.util.function.Supplier;
import org.bukkit.Server;
import org.bukkit.World;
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

  /** External read ports sampled alongside Paper's live server state. */
  record Sources(
      StatsPaperPorts ports,
      IntSupplier activeRwfMatches,
      Supplier<Optional<SimulationState.SimulationSnapshot>> simulation,
      ServerHealthReadings readings) {

    Sources {
      Objects.requireNonNull(ports, "ports");
      Objects.requireNonNull(activeRwfMatches, "activeRwfMatches");
      Objects.requireNonNull(simulation, "simulation");
      Objects.requireNonNull(readings, "readings");
    }
  }

  private final Server server;
  private final StatsPaperPorts ports;
  private final IntSupplier activeRwfMatches;
  private final Supplier<Optional<SimulationState.SimulationSnapshot>> simulation;
  private final ServerHealthReadings readings;
  private final AtomicReference<StatsWire.@Nullable ServerHealthSnapshot> latest =
      new AtomicReference<>();

  ServerHealthSampler(Server server, Sources sources) {
    this.server = Objects.requireNonNull(server, "server");
    Objects.requireNonNull(sources, "sources");
    this.ports = sources.ports();
    this.activeRwfMatches = sources.activeRwfMatches();
    this.simulation = sources.simulation();
    this.readings = sources.readings();
  }

  public ServerHealthSampler(
      Server server,
      StatsPaperPorts ports,
      IntSupplier activeRwfMatches,
      Supplier<Optional<SimulationState.SimulationSnapshot>> simulation) {
    this(
        server,
        new Sources(ports, activeRwfMatches, simulation, new PaperServerHealthReadings(server)));
  }

  /** Samples health and the survival simulation level, when that module published one. */
  public static ServerHealthSampler of(
      Server server, StatsPaperPorts ports, StatsSignalListener signals, Services services) {
    var readings =
        services
            .find(ServerHealthReadings.class)
            .orElseGet(() -> new PaperServerHealthReadings(server));
    return new ServerHealthSampler(
        server,
        new Sources(
            ports,
            signals::activeRwfMatches,
            () -> services.find(SimulationState.class).map(SimulationState::current),
            readings));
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
    var raw = readings.tps();
    if (raw.length < 3) {
      throw new IllegalStateException("getTPS returned " + raw.length + " values");
    }
    return new double[] {clampTps(raw[0]), clampTps(raw[1]), clampTps(raw[2])};
  }

  private MsptStats readMspt() {
    double avg = clampMs(readings.averageTickTimeMs());
    return computeTickPercentiles(readings.tickTimesNanos(), avg);
  }

  /** Tick times over the last 100 ticks, with the median, for the metrics endpoint. */
  MsptStats tickTimes() {
    return readMspt();
  }

  /** Reads the number of ticking block entities in a world already sampled on the main thread. */
  int tickableBlockEntities(World world) {
    return readings.tickableBlockEntities(world);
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
      list.add(
          new StatsWire.WorldHealthSnapshot(
              world.getName(),
              humanPlayers,
              Math.max(0, readings.loadedChunks(world)),
              Math.max(0, readings.entityCount(world)),
              Math.floorMod(world.getTime(), TICKS_PER_DAY),
              world.hasStorm(),
              world.isThundering(),
              readings.simulationDistance(world),
              readings.monsterSpawnLimit(world),
              readings.animalSpawnLimit(world)));
    }
    return List.copyOf(list);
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
