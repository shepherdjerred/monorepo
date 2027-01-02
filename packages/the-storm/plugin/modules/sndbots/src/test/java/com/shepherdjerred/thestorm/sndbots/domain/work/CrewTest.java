package com.shepherdjerred.thestorm.sndbots.domain.work;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Whose feet and bodies are where. */
final class CrewTest {

  private static final CombatantId ASH = new CombatantId(0);
  private static final CombatantId BIRCH = new CombatantId(1);

  private static Crew birch(double x, double y) {
    return new Crew(List.of(new Crew.Member(BIRCH, "red", new Vec3(x, y, 8.5))));
  }

  @Test
  void aBlockBearsAFriendButNotAnEnemyOrOneself() {
    var floor = new BlockPos(8, 4, 8);
    var crew = birch(8.5, 5);
    assertThat(crew.bears(floor, ASH, "red")).isTrue();
    assertThat(crew.bears(floor, ASH, "blue")).isFalse();
    assertThat(crew.bears(floor, BIRCH, "red")).isFalse();
    assertThat(crew.bears(floor.down(), ASH, "red")).isFalse();
  }

  @Test
  void aFriendOnAnEdgeStandsOnBothBlocks() {
    var crew = birch(9, 5);
    assertThat(crew.bears(new BlockPos(8, 4, 8), ASH, "red")).isTrue();
    assertThat(crew.bears(new BlockPos(9, 4, 8), ASH, "red")).isTrue();
    assertThat(crew.bears(new BlockPos(10, 4, 8), ASH, "red")).isFalse();
  }

  @Test
  void aFriendMayStandOnASlabOrAFence() {
    var crew = birch(8.5, 5.5);
    assertThat(crew.bears(new BlockPos(8, 5, 8), ASH, "red")).isTrue();
    assertThat(crew.bears(new BlockPos(8, 4, 8), ASH, "red")).isTrue();
  }

  @Test
  void aBodyFillsTheCellsItIsIn() {
    var crew = birch(8.5, 5);
    assertThat(crew.fills(new BlockPos(8, 5, 8), ASH)).isTrue();
    assertThat(crew.fills(new BlockPos(8, 6, 8), ASH)).isTrue();
    assertThat(crew.fills(new BlockPos(8, 7, 8), ASH)).isFalse();
    assertThat(crew.fills(new BlockPos(8, 4, 8), ASH)).isFalse();
    assertThat(crew.fills(new BlockPos(8, 5, 8), BIRCH)).isFalse();
    assertThat(crew.fills(new BlockPos(8, 5, 8))).isTrue();
  }
}
