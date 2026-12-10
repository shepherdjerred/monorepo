package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

final class SpawnDepartureTest {

  @Test
  void insideSpawnTownIsNotADeparture() {
    assertThat(SpawnDeparture.leftSpawn(WorldBucket.WORLD, GameModeBucket.SURVIVAL, true))
        .isFalse();
  }

  @Test
  void survivalOutsideSpawnTownInTheMainWorldIsADeparture() {
    assertThat(SpawnDeparture.leftSpawn(WorldBucket.WORLD, GameModeBucket.SURVIVAL, false))
        .isTrue();
  }

  @ParameterizedTest
  @EnumSource(
      value = WorldBucket.class,
      names = {"FRONTIER", "MAP2", "SKYLANDS", "WORLD_NETHER", "WORLD_THE_END"})
  void everyOtherSurvivalWorldCounts(WorldBucket world) {
    assertThat(SpawnDeparture.leftSpawn(world, GameModeBucket.SURVIVAL, false)).isTrue();
  }

  @ParameterizedTest
  @EnumSource(
      value = WorldBucket.class,
      names = {"ARENA", "RWF", "CREATIVE", "OTHER"})
  void minigameCreativeAndUnknownWorldsNeverCount(WorldBucket world) {
    for (var mode : GameModeBucket.values()) {
      assertThat(SpawnDeparture.leftSpawn(world, mode, false)).isFalse();
    }
  }

  @ParameterizedTest
  @EnumSource(
      value = GameModeBucket.class,
      names = {"CREATIVE", "ARENA", "RWF"})
  void nonSurvivalPlayInASurvivalWorldNeverCounts(GameModeBucket mode) {
    assertThat(SpawnDeparture.leftSpawn(WorldBucket.FRONTIER, mode, false)).isFalse();
  }
}
