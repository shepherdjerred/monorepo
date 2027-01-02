package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import org.junit.jupiter.api.Test;

final class LandscapeTest {

  private static final BlockPos STREET = new BlockPos(18, Town.GROUND, 18);

  private final Landscape land = Town.hamlet().land().copy();

  @Test
  void aCraterLeavesAHoleAndSaysWhichColumnsSank() {
    var before = land.column(STREET.x(), STREET.z());
    var changed = land.crater(STREET, 3);
    var after = land.column(STREET.x(), STREET.z());
    assertThat(after.height()).isEqualTo(before.height() - 3);
    assertThat(changed).contains(after).hasSizeGreaterThan(20);
    assertThat(land.blocks().shape(STREET.down())).isEqualTo(BlockShape.PASSABLE);
  }

  @Test
  void aWallStandsOnTheGroundAndAFloodFillsOnlyWhatIsEmpty() {
    var end = STREET.offset(0, 0, 2);
    assertThat(land.wall(STREET, end, 3)).hasSize(3);
    assertThat(land.column(STREET.x(), STREET.z()).top()).isEqualTo(Stuff.RUBBLE);
    var wet = land.flood(STREET.offset(-1, 0, 0), end);
    assertThat(wet).hasSize(3).allMatch(column -> column.top() == Stuff.WATER);
    assertThat(land.at(STREET)).isEqualTo(Stuff.RUBBLE);
  }

  @Test
  void aBattleDigsUpItsOwnCopyOfTheTown() {
    var other = land.copy();
    other.crater(STREET, 3);
    assertThat(land.at(STREET.down())).isEqualTo(Stuff.ROAD);
    assertThat(land.blocks().shape(STREET.down())).isEqualTo(BlockShape.FULL);
  }
}
