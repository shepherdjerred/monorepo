package com.shepherdjerred.thestorm.sndbots.sim;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.LeverCurves;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.work.Handiwork;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import java.util.List;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** The lab's bodies dig and build in exactly the time a search is told they need. */
final class SimWorkTest {

  private static final BlockPos WALL = new BlockPos(10, 5, 8);

  private final BlockGrid blocks = new BlockGrid(new GridBounds(new BlockPos(0, 0, 0), 16, 16, 16));
  private final SimFighter ash = fighter(0);
  private final SimFighter birch = fighter(1);
  private final List<SimFighter> all = List.of(ash, birch);
  private final SimWork work =
      new SimWork(
          Quarry.earth(blocks), new SimCombat(blocks, all, new Sounds(), new SplittableRandom(1)));
  private long tick;

  SimWorkTest() {
    for (var x = 0; x < 16; x++) {
      for (var z = 0; z < 16; z++) blocks.set(new BlockPos(x, 4, z), Block.SOLID);
    }
    blocks.set(WALL, Block.SOLID);
    spawn(ash, new Vec3(8.5, 5, 8.5));
    spawn(birch, new Vec3(5.5, 5, 8.5));
    work.look(all, tick);
  }

  private static SimFighter fighter(int number) {
    var personality = Fixtures.personality("ash", "Ash_42", 0.5);
    var profile =
        new BotProfile(
            new CombatantId(number),
            number,
            personality.id(),
            Fixtures.RED,
            Kit.BERSERKER,
            LeverCurves.at(0.5),
            personality.style(),
            personality.roles(),
            personality.archetype(),
            personality.quirks(),
            Set.of());
    return new SimFighter(new UUID(0, number), "red", profile, 1);
  }

  private void spawn(SimFighter bot, Vec3 at) {
    bot.live(at);
    bot.arms = new SimBattle.Arms(15, 0, new SimBattle.Blade(6, 1.6), 6);
    bot.body.heldSlot = 1;
    work.begin(bot);
  }

  private BlockWork plan() {
    return work.of(ash.profile.id()).orElseThrow();
  }

  private int ticks(BlockPos cell) {
    return plan().breakTicks(cell.x(), cell.y(), cell.z());
  }

  private void act(BodyCommand command) {
    work.look(all, ++tick);
    work.act(ash, List.of(command));
  }

  @Test
  void aBlockTakesAsLongAsTheSearchIsTold() {
    var ticks = ticks(WALL);
    assertThat(ticks).isEqualTo(3);
    for (var n = 0; n < ticks; n++) {
      assertThat(blocks.at(WALL)).isEqualTo(Block.SOLID);
      act(new BodyCommand.Break(WALL));
    }
    assertThat(blocks.at(WALL)).isEqualTo(Block.AIR);
    assertThat(ash.body.heldSlot).isEqualTo(1);
    assertThat(plan().blocks()).isEqualTo(Handiwork.SUPPLY + 1);
  }

  @Test
  void aToolIsInHandMeanwhile() {
    act(new BodyCommand.Break(WALL));
    assertThat(ash.body.heldSlot).isEqualTo(SimWork.TOOLS);
    act(new BodyCommand.Sneak(false));
    assertThat(ash.body.heldSlot).isEqualTo(1);
  }

  @Test
  void theBlockAFriendStandsOnStays() {
    var floor = new BlockPos(5, 4, 8);
    assertThat(plan().mayBreak(5, 4, 8)).isFalse();
    for (var n = 0; n < 20; n++) act(new BodyCommand.Break(floor));
    assertThat(blocks.at(floor)).isEqualTo(Block.SOLID);
    assertThat(plan().mayBreak(8, 4, 8)).as("its own").isTrue();
  }

  @Test
  void aBlockGoesAgainstAnotherAndNotIntoABody() {
    act(new BodyCommand.Place(WALL.up()));
    assertThat(blocks.at(WALL.up())).isEqualTo(Block.SOLID);
    tick += plan().placeTicks();
    act(new BodyCommand.Place(new BlockPos(8, 7, 5)));
    act(new BodyCommand.Place(new BlockPos(8, 5, 8)));
    act(new BodyCommand.Place(new BlockPos(5, 5, 8)));
    assertThat(blocks.at(new BlockPos(8, 7, 5))).as("in mid-air").isEqualTo(Block.AIR);
    assertThat(blocks.at(new BlockPos(8, 5, 8))).as("itself").isEqualTo(Block.AIR);
    assertThat(blocks.at(new BlockPos(5, 5, 8))).as("a friend").isEqualTo(Block.AIR);
    assertThat(plan().mayPlace(5, 5, 8)).isFalse();
    assertThat(plan().blocks()).isEqualTo(Handiwork.SUPPLY - 1);
  }

  @Test
  void theDeadDoNoWorkAndTheNextLifeBeginsAfresh() {
    act(new BodyCommand.Place(WALL.up()));
    ash.body.alive = false;
    work.look(all, ++tick);
    assertThat(work.of(ash.profile.id())).isEmpty();
    spawn(ash, new Vec3(8.5, 5, 8.5));
    assertThat(plan().blocks()).isEqualTo(Handiwork.SUPPLY);
  }
}
