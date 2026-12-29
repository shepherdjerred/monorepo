package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.stats.app.StatsService;
import java.util.Optional;
import org.bukkit.Server;
import org.bukkit.World;
import org.jspecify.annotations.Nullable;

/** Deterministic {@link ServerHealthReadings} test double for MockBukkit tests. */
final class FakeServerHealthReadings implements ServerHealthReadings {

  private static final FakeServerHealthReadings INSTANCE = new FakeServerHealthReadings();

  private FakeServerHealthReadings() {}

  static ServerHealthReadings healthy() {
    return INSTANCE;
  }

  static ServerHealthSampler samplerFor(Server server, StatsPaperPorts ports) {
    return new ServerHealthSampler(
        server, new ServerHealthSampler.Sources(ports, () -> 0, Optional::empty, INSTANCE));
  }

  static StatsSampler.Context samplerContext(
      Server server, StatsService service, StatsPaperPorts ports, PlayerStateReader reader) {
    return new StatsSampler.Context(
        server, service, ports, reader, null, samplerFor(server, ports));
  }

  @Override
  public double[] tps() {
    return new double[] {20.0, 20.0, 20.0};
  }

  @Override
  public double averageTickTimeMs() {
    return 10.0;
  }

  @Override
  public long[] tickTimesNanos() {
    return new long[] {10_000_000L};
  }

  @Override
  public int loadedChunks(World world) {
    return 0;
  }

  @Override
  public int entityCount(World world) {
    return world.getEntities().size();
  }

  @Override
  public int tickableBlockEntities(World world) {
    return 0;
  }

  @Override
  public @Nullable Integer simulationDistance(World world) {
    return null;
  }

  @Override
  public @Nullable Integer monsterSpawnLimit(World world) {
    return null;
  }

  @Override
  public @Nullable Integer animalSpawnLimit(World world) {
    return null;
  }
}
