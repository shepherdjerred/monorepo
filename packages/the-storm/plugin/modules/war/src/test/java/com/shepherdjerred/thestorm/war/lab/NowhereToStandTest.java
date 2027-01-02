package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.war.domain.Gear;
import java.util.Set;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/**
 * Whole wars over a moat attackers must swim and round a cliff nobody gets up. An order to be in
 * either breaks a battle off, as it does on a server.
 */
@Tag("simulation")
final class NowhereToStandTest {

  private static final int CHUNK = 16;
  private static final Cell MOAT = new Cell(-1, 1);
  private static final Cell CLIFF = new Cell(1, 0);

  private static final WarLab.Ground GROUND = WarLab.Ground.of(town(), LabMain.SHIPPED);

  /** The hamlet behind a moat a chunk wide, with a cliff for one of its plots. */
  private static Town town() {
    var town = Town.hamlet();
    var land = town.land().copy();
    var low = land.bounds().origin();
    var depth = land.bounds().sizeZ();
    land.fill(
        new BlockPos(MOAT.x() * CHUNK, Town.GROUND - 5, low.z()),
        new BlockPos(MOAT.x() * CHUNK + CHUNK - 1, Town.GROUND - 1, low.z() + depth - 1),
        Stuff.WATER);
    land.fill(
        new BlockPos(CLIFF.x() * CHUNK, Town.GROUND, CLIFF.z() * CHUNK),
        new BlockPos(CLIFF.x() * CHUNK + CHUNK - 1, Town.GROUND + 8, CLIFF.z() * CHUNK + CHUNK - 1),
        Stuff.RUBBLE);
    return new Town("crags", land, town.field(), town.area());
  }

  @ParameterizedTest
  @CsvSource({"battle,3", "player,1"})
  void nobodyIsSentWhereNobodyCanStand(String course, long seed) {
    assertThat(GROUND.survey().posts()).doesNotContainKeys(MOAT, CLIFF);
    var fight =
        new WarLab.Fight(
            Course.named(course).sized(30), Gear.IRON, new WarLab.Terms(120, true, Set.of()));
    var losses = WarLab.run(GROUND, fight, seed).card().losses();
    // They do meet, so squads have been broken up on both banks.
    assertThat(losses.attackers()).isPositive();
    assertThat(losses.defenders()).isPositive();
  }
}
