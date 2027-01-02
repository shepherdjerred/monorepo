package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Tag;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Squads over ground that has been shelled since the bots' map of it was made. While bots made for
 * points on that map's way, four of seed 16's five never got across, and even once they gave up on
 * those out of reach one of seed 11's went nearly twice as far as it had to.
 */
@Tag("simulation")
final class CrateredWalkTest {

  private static final WarLab.Ground GROUND = WarLab.Ground.of(Town.flat(), LabMain.SHIPPED);

  @ParameterizedTest
  @ValueSource(longs = {11, 16})
  void everyoneGetsAcrossWithoutGoingFarOutOfTheWay(long seed) {
    var result = new TrialRun(GROUND, Trial.CRATERED, seed).run();
    assertThat(result.trips()).hasSize(Trial.CRATERED.squad());
    for (var trip : result.trips()) {
      var best = trip.best().orElseThrow();
      assertThat(trip.blocks()).isLessThan(best.blocks() * 1.15);
    }
  }
}
