package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.Claim;
import com.shepherdjerred.thestorm.sndbots.domain.live.Flood;
import com.shepherdjerred.thestorm.sndbots.domain.live.Goal;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.live.SearchRequest;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import java.util.HashSet;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** One bot makes a way for all its friends who are cut off with it. */
final class CrossingsTest {

  /** Three strips of ground 20 wide, with walls too high to jump between them. */
  private static final BlockView GROUND =
      BlockGrid.of(
              new GridBounds(new BlockPos(0, 0, 0), 62, 16, 30),
              (x, y, z) -> y < 3 || x % 21 == 20 ? Block.SOLID : Block.AIR)
          .now();

  private final Set<CombatantId> dead = new HashSet<>();
  private final Crossings crossings = new Crossings(bot -> !dead.contains(bot));

  private static Reach around(Vec3 feet) {
    var nowhere = Goal.in(BlockPos.of(feet), BlockPos.of(feet), (x, y, z) -> false);
    return new Flood(GROUND).from(GROUND, SearchRequest.of(feet, nowhere));
  }

  private static Claim claim(int bot, TeamId team, double from, int to) {
    var feet = new Vec3(from, 3, 5.5 + bot);
    var end = new BlockPos(to, 3, 20);
    return new Claim(Fixtures.combatant(bot, team, feet), around(feet), around(end.feet()), end);
  }

  @Test
  void friendsBehindTheSameWallWait() {
    var first = claim(1, Fixtures.RED, 5.5, 30);
    assertThat(crossings.claim(first, 0, 100)).isTrue();
    assertThat(crossings.taken(first, 1)).as("by itself").isFalse();
    assertThat(crossings.claim(claim(2, Fixtures.RED, 15.5, 36), 1, 100)).isFalse();
  }

  @Test
  void othersDoNot() {
    crossings.claim(claim(1, Fixtures.RED, 5.5, 30), 0, 100);
    assertThat(crossings.taken(claim(2, Fixtures.BLUE, 5.5, 30), 1)).as("an enemy").isFalse();
    assertThat(crossings.taken(claim(2, Fixtures.RED, 50.5, 30), 1)).as("from elsewhere").isFalse();
    assertThat(crossings.taken(claim(2, Fixtures.RED, 5.5, 50), 1)).as("to elsewhere").isFalse();
  }

  @Test
  void aWayIsFreeOnceItsDiggerIsDoneOrDeadOrTooSlow() {
    var first = claim(1, Fixtures.RED, 5.5, 30);
    var second = claim(2, Fixtures.RED, 15.5, 30);
    crossings.claim(first, 0, 100);
    crossings.leave(new CombatantId(1));
    assertThat(crossings.taken(second, 1)).as("done").isFalse();

    crossings.claim(first, 1, 100);
    dead.add(new CombatantId(1));
    assertThat(crossings.taken(second, 2)).as("dead").isFalse();

    dead.clear();
    crossings.claim(first, 2, 100);
    crossings.claim(first, 90, 190);
    assertThat(crossings.taken(second, 99)).isTrue();
    assertThat(crossings.claim(second, 100, 200)).as("starting again gives no more time").isTrue();
    assertThat(crossings.taken(first, 101)).isTrue();
  }
}
