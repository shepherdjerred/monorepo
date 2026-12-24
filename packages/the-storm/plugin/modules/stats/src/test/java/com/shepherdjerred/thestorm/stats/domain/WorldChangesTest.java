package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.stats.domain.WorldChanges.Change;
import org.junit.jupiter.api.Test;

/** Which world changes took a route the server offers. */
final class WorldChangesTest {

  @Test
  void aNetherPortalBackToTheSavedOverworldIsExpected() {
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.WORLD_NETHER,
                    WorldBucket.FRONTIER,
                    WorldChangeCause.NETHER_PORTAL,
                    false,
                    WorldBucket.FRONTIER)))
        .isEmpty();
  }

  @Test
  void aNetherPortalToAnotherOverworldIsAMismatch() {
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.WORLD_NETHER,
                    WorldBucket.WORLD,
                    WorldChangeCause.NETHER_PORTAL,
                    false,
                    WorldBucket.FRONTIER)))
        .contains(WorldChangeAnomaly.NETHER_ORIGIN_MISMATCH);
  }

  @Test
  void aPearlOutOfTheNetherIsJudgedLikeItsPortalAndTheEndExitIsSanctioned() {
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.WORLD_NETHER,
                    WorldBucket.FRONTIER,
                    WorldChangeCause.ENDER_PEARL,
                    false,
                    WorldBucket.FRONTIER)))
        .isEmpty();
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.WORLD_THE_END,
                    WorldBucket.FRONTIER,
                    WorldChangeCause.UNKNOWN,
                    false,
                    WorldBucket.FRONTIER)))
        .isEmpty();
  }

  @Test
  void aNetherPortalWithoutASavedOriginIsFlagged() {
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.WORLD_NETHER,
                    WorldBucket.WORLD,
                    WorldChangeCause.NETHER_PORTAL,
                    false,
                    null)))
        .contains(WorldChangeAnomaly.NETHER_ORIGIN_MISSING);
  }

  @Test
  void routedTravelRespawnsAndLeavingTheEndAreSanctioned() {
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.FRONTIER, WorldBucket.WORLD, WorldChangeCause.PLUGIN, true, null)))
        .isEmpty();
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.WORLD_NETHER,
                    WorldBucket.WORLD,
                    WorldChangeCause.RESPAWN,
                    false,
                    WorldBucket.FRONTIER)))
        .isEmpty();
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.WORLD_THE_END,
                    WorldBucket.FRONTIER,
                    WorldChangeCause.END_PORTAL,
                    false,
                    null)))
        .isEmpty();
  }

  @Test
  void anUndeclaredPluginOrCommandMoveBetweenOverworldsIsUnsanctioned() {
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.FRONTIER, WorldBucket.WORLD, WorldChangeCause.PLUGIN, false, null)))
        .contains(WorldChangeAnomaly.UNSANCTIONED_ENTRY);
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.MAP2,
                    WorldBucket.FRONTIER,
                    WorldChangeCause.ENDER_PEARL,
                    false,
                    null)))
        .contains(WorldChangeAnomaly.UNSANCTIONED_ENTRY);
  }

  @Test
  void leavingMinigamesAndEnteringTheNetherAreNotJudged() {
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.ARENA, WorldBucket.WORLD, WorldChangeCause.PLUGIN, false, null)))
        .isEmpty();
    assertThat(
            WorldChanges.anomaly(
                new Change(
                    WorldBucket.FRONTIER,
                    WorldBucket.WORLD_NETHER,
                    WorldChangeCause.NETHER_PORTAL,
                    false,
                    null)))
        .isEmpty();
  }
}
