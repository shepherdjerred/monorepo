package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.live.Labour;
import com.shepherdjerred.thestorm.sndbots.domain.live.Step;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Nobody shuts a friend's way or takes the ground from under it. */
final class BywaysTest {
  private static final BlockPos CELL = new BlockPos(5, 3, 5);
  private static final BlockWork ANYTHING =
      new BlockWork() {
        @Override
        public int breakTicks(int x, int y, int z) {
          return 7;
        }

        @Override
        public boolean falls(int x, int y, int z) {
          return false;
        }

        @Override
        public int blocks() {
          return 3;
        }
      };

  private final Byways byways = new Byways();
  private static final CombatantId SELF = new CombatantId(1);
  private static final CombatantId FRIEND = new CombatantId(2);

  private BlockWork spared(CombatantId... living) {
    return byways.spare(
        ANYTHING,
        SELF,
        Arrays.stream(living)
            .map(id -> Fixtures.combatant(id.value(), Fixtures.RED, new Vec3(1.5, 3, 1.5)))
            .toList());
  }

  private static Step step(BlockPos to, Labour... labour) {
    return new Step(to, new Waypoint(to.feet(), Hop.WALK), 5, List.of(labour));
  }

  @Test
  void aFriendsNextStepsAreLeftAlone() {
    byways.take(FRIEND, List.of(step(CELL)));
    var work = spared(SELF, FRIEND);
    assertThat(work.mayPlace(5, 3, 5)).as("at its feet").isFalse();
    assertThat(work.mayPlace(5, 4, 5)).as("at its head").isFalse();
    assertThat(work.mayPlace(5, 5, 5)).as("over it").isTrue();
    assertThat(work.mayBreak(5, 2, 5)).as("under it").isFalse();
    assertThat(work.mayBreak(5, 3, 5)).as("in its way").isTrue();
    assertThat(work.breakTicks(5, 3, 5)).isEqualTo(7);
    assertThat(work.blocks()).isEqualTo(3);
  }

  @Test
  void nobodyMindsItselfOrWhoIsNotAmongItsLivingFriends() {
    byways.take(SELF, List.of(step(CELL)));
    byways.take(FRIEND, List.of(step(CELL)));
    assertThat(spared(SELF).mayPlace(5, 3, 5)).isTrue();
  }

  @Test
  void whatAFriendHasYetToDigToIsAnybodys() {
    byways.take(FRIEND, List.of(step(CELL, new Labour(Labour.Kind.BREAK, CELL, 9))));
    assertThat(spared(SELF, FRIEND).mayBreak(5, 2, 5)).isTrue();
  }
}
