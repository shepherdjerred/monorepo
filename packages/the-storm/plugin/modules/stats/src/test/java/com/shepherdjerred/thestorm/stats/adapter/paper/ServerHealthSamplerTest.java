package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.module.Services;
import java.util.List;
import java.util.Optional;
import java.util.function.Function;
import java.util.function.Supplier;
import org.bukkit.Server;
import org.bukkit.World;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

final class ServerHealthSamplerTest {

  private static Server mockServerWithOverworld() {
    var server = mock(Server.class);
    var world = mock(World.class);
    when(world.getName()).thenReturn("world");
    when(world.getPlayers()).thenReturn(List.of());
    when(world.getTime()).thenReturn(6000L);
    when(world.getFullTime()).thenReturn(24_000L * 3);
    when(world.hasStorm()).thenReturn(true);
    when(world.isThundering()).thenReturn(false);
    when(server.getOnlinePlayers()).thenReturn(List.of());
    when(server.getWorld("world")).thenReturn(world);
    when(server.getWorlds()).thenReturn(List.of(world));
    return server;
  }

  private static ServerHealthSampler samplerWith(Server server, ServerHealthReadings readings) {
    return new ServerHealthSampler(
        server,
        new ServerHealthSampler.Sources(
            StatsPaperPorts.discover(new Services()), () -> 2, Optional::empty, readings));
  }

  @Test
  void mapsHealthyReadingsIntoSnapshotWithClamping() {
    var server = mockServerWithOverworld();
    var readings = new FakeReadings();
    readings.tps = () -> new double[] {20.45, 19.345, -1.0};
    readings.averageTickTimeMs = () -> 12.346;
    readings.tickTimesNanos = () -> new long[] {10_000_000L, 20_000_000L, 40_000_000L};
    readings.loadedChunks = world -> 412;
    readings.entityCount = world -> 987;
    readings.simulationDistance = world -> 8;
    readings.monsterSpawnLimit = world -> 50;
    readings.animalSpawnLimit = world -> 10;
    var sampler = samplerWith(server, readings);

    var snapshot = sampler.sample();

    assertThat(snapshot.tps1m()).isEqualTo(20.0);
    assertThat(snapshot.tps5m()).isEqualTo(19.35);
    assertThat(snapshot.tps15m()).isEqualTo(0.0);
    assertThat(snapshot.msptAvg()).isEqualTo(12.35);
    assertThat(snapshot.msptP95()).isEqualTo(40.0);
    assertThat(snapshot.msptMax()).isEqualTo(40.0);
    assertThat(snapshot.activeRwfMatches()).isEqualTo(2);
    assertThat(snapshot.windmillRaining()).isTrue();
    assertThat(snapshot.windmillThundering()).isFalse();
    assertThat(snapshot.moonPhase()).isEqualTo(3);
    assertThat(snapshot.worlds()).hasSize(1);
    var worldSnap = snapshot.worlds().getFirst();
    assertThat(worldSnap.world()).isEqualTo("world");
    assertThat(worldSnap.loadedChunks()).isEqualTo(412);
    assertThat(worldSnap.entities()).isEqualTo(987);
    assertThat(worldSnap.simulationDistance()).isEqualTo(8);
    assertThat(worldSnap.monsterCap()).isEqualTo(50);
    assertThat(worldSnap.animalCap()).isEqualTo(10);
  }

  @Test
  void propagatesTpsFailureAndRetainsPreviousSnapshot() {
    var server = mockServerWithOverworld();
    var readings = FakeReadings.healthy();
    var sampler = samplerWith(server, readings);

    var initial = sampler.sample();
    readings.tps =
        () -> {
          throw new IllegalStateException("tps read failed");
        };

    assertThatThrownBy(sampler::sample)
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("tps read failed");
    assertThat(sampler.latestOrCapture()).isSameAs(initial);
  }

  @Test
  void rejectsShortTpsArrayInsteadOfReportingFakeTwenty() {
    var server = mockServerWithOverworld();
    var readings = FakeReadings.healthy();
    readings.tps = () -> new double[] {19.5, 19.0};
    var sampler = samplerWith(server, readings);

    assertThatThrownBy(sampler::sample)
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("getTPS returned 2 values");
    assertThatThrownBy(sampler::latestOrCapture)
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("getTPS returned 2 values");
  }

  @Test
  void propagatesAverageTickTimeFailureInsteadOfReportingZero() {
    var server = mockServerWithOverworld();
    var readings = FakeReadings.healthy();
    readings.averageTickTimeMs =
        () -> {
          throw new IllegalStateException("mspt avg failed");
        };
    var sampler = samplerWith(server, readings);

    assertThatThrownBy(sampler::sample)
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("mspt avg failed");
  }

  @Test
  void propagatesTickTimesFailureInsteadOfReportingZero() {
    var server = mockServerWithOverworld();
    var readings = FakeReadings.healthy();
    readings.tickTimesNanos =
        () -> {
          throw new IllegalStateException("tick times failed");
        };
    var sampler = samplerWith(server, readings);

    assertThatThrownBy(sampler::sample)
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("tick times failed");
  }

  @Test
  void propagatesLoadedChunksFailureInsteadOfReportingZero() {
    var server = mockServerWithOverworld();
    var readings = FakeReadings.healthy();
    readings.loadedChunks =
        world -> {
          throw new IllegalStateException("loaded chunks failed");
        };
    var sampler = samplerWith(server, readings);

    assertThatThrownBy(sampler::sample)
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("loaded chunks failed");
  }

  @Test
  void propagatesEntityCountFailureInsteadOfReportingZero() {
    var server = mockServerWithOverworld();
    var readings = FakeReadings.healthy();
    readings.entityCount =
        world -> {
          throw new IllegalStateException("entity count failed");
        };
    var sampler = samplerWith(server, readings);

    assertThatThrownBy(sampler::sample)
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("entity count failed");
  }

  private static final class FakeReadings implements ServerHealthReadings {
    Supplier<double[]> tps = () -> new double[] {19.8, 19.6, 19.4};
    Supplier<Double> averageTickTimeMs = () -> 14.5;
    Supplier<long[]> tickTimesNanos = () -> new long[] {12_000_000L, 15_000_000L, 18_000_000L};
    Function<World, Integer> loadedChunks = world -> 128;
    Function<World, Integer> entityCount = world -> 240;
    Function<World, @Nullable Integer> simulationDistance = world -> 10;
    Function<World, @Nullable Integer> monsterSpawnLimit = world -> 70;
    Function<World, @Nullable Integer> animalSpawnLimit = world -> 10;

    static FakeReadings healthy() {
      return new FakeReadings();
    }

    @Override
    public double[] tps() {
      return tps.get();
    }

    @Override
    public double averageTickTimeMs() {
      return averageTickTimeMs.get();
    }

    @Override
    public long[] tickTimesNanos() {
      return tickTimesNanos.get();
    }

    @Override
    public int loadedChunks(World world) {
      return loadedChunks.apply(world);
    }

    @Override
    public int entityCount(World world) {
      return entityCount.apply(world);
    }

    @Override
    public int tickableBlockEntities(World world) {
      return 0;
    }

    @Override
    public @Nullable Integer simulationDistance(World world) {
      return simulationDistance.apply(world);
    }

    @Override
    public @Nullable Integer monsterSpawnLimit(World world) {
      return monsterSpawnLimit.apply(world);
    }

    @Override
    public @Nullable Integer animalSpawnLimit(World world) {
      return animalSpawnLimit.apply(world);
    }
  }
}
