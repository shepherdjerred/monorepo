package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.Goal;
import com.shepherdjerred.thestorm.sndbots.domain.live.Pilot;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.live.SearchRequest;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.Boxes;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Optional;
import java.util.Random;
import java.util.concurrent.CompletableFuture;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Finding out where bots are cut off, and how much of it is done at a time. */
final class FloodsTest {
  private static final Vec3 NEAR = new Vec3(5.5, 3, 5.5);
  private static final Vec3 FAR = new Vec3(5.5, 3, 125.5);
  private static final BlockPos OVER = new BlockPos(5, 3, 100);
  private static final BlockPos BACK = new BlockPos(5, 3, 5);
  private static final int BANK = 256 * 62;

  /** The steps out of one cell, which may be one too many. */
  private static final int SLACK = 40;

  private final Floods floods = new Floods();
  private final BlockGrid ground = banks();

  /** The last that was waited for. */
  private Optional<Reach> answer = Optional.empty();

  /** Two banks of 256 by 62 blocks with a gap between them that is too wide to leap. */
  private static BlockGrid banks() {
    return BlockGrid.of(
        new GridBounds(new BlockPos(0, 0, 0), 256, 16, 128),
        (x, y, z) -> y < 3 && (z < 62 || z > 65) ? Block.SOLID : Block.AIR);
  }

  private Optional<Reach> ask(int bot, Vec3 from, BlockPos to, long tick) {
    var self = Fixtures.combatant(bot, Fixtures.RED, from);
    return floods.ask(
        new Pilot.Scene(self, tick, ground.publish(), false), SearchRequest.of(from, Goal.at(to)));
  }

  /** Asks every few ticks from {@code tick} until there is an answer, and gives when that was. */
  private long answered(int bot, Vec3 from, BlockPos to, long tick) {
    var now = tick;
    answer = ask(bot, from, to, now);
    while (answer.isEmpty()) {
      assertThat(floods.looked()).isLessThanOrEqualTo(Floods.CELLS_A_TICK * (now + 5) + SLACK);
      now += 5;
      answer = ask(bot, from, to, now);
    }
    return now;
  }

  /** A bot cut off on one bank takes a few thoughts to find that out, and then all there know. */
  @Test
  void oneLookAtWhatIsCutOffServesEverybodyThere() {
    assertThat(answered(1, NEAR, OVER, 1)).isGreaterThan(1);
    assertThat(floods.looked()).isEqualTo(BANK);
    for (var bot = 2; bot < 22; bot++)
      assertThat(ask(bot, new Vec3(bot + 10.5, 3, 40.5), OVER, 1)).isPresent();
    assertThat(floods.looked()).isEqualTo(BANK);
  }

  @Test
  void noTickSeesMoreThanItsShareHoweverManyAsk() {
    for (var tick = 1; tick < 40; tick++) {
      var before = floods.looked();
      for (var bot = 0; bot < 40; bot++) {
        var near = bot % 2 == 0;
        ask(bot, near ? NEAR : FAR, near ? OVER : BACK, tick);
      }
      assertThat(floods.looked() - before)
          .as("tick %d", tick)
          .isLessThanOrEqualTo((tick == 1 ? Floods.CELLS_AT_ONCE : Floods.CELLS_A_TICK) + SLACK);
    }
    assertThat(floods.looked()).as("each bank once").isEqualTo(2 * BANK);
  }

  @Test
  void severalWorkersAskingAtOnceSeeNoMoreThanOneWould() {
    var asking =
        IntStream.range(0, 8)
            .mapToObj(bot ->
                CompletableFuture.runAsync(() -> {
                  for (var n = 0; n < 50; n++)
                    ask(
                        bot,
                        new Vec3(5.5, 3, bot % 2 == 0 ? 5.5 : 100.5),
                        bot % 2 == 0 ? OVER : BACK,
                        1);
                }))
            .toList();
    asking.forEach(CompletableFuture::join);
    assertThat(floods.looked()).isLessThanOrEqualTo(Floods.CELLS_AT_ONCE + SLACK);
  }

  /** Or whoever is cut off elsewhere would wait for a bot that has been killed. */
  @Test
  void aLookNobodyGoesOnWithIsGivenUp() {
    assertThat(ask(1, NEAR, OVER, 1)).isEmpty();
    assertThat(answered(2, FAR, BACK, 2)).isLessThan(2 + Floods.GIVEN_UP_TICKS + 20);
  }

  @Test
  void whatChangesWhileItLooksIsInTheAnswer() {
    assertThat(ask(1, NEAR, OVER, 1)).isEmpty();
    bridge(5);
    var now = answered(1, NEAR, OVER, 6);
    assertThat(ask(1, NEAR, OVER, now + 5).orElseThrow().met()).isTrue();
  }

  private void bridge(int x) {
    for (var z = 62; z <= 65; z++) ground.set(new BlockPos(x, 2, z), Block.SOLID);
  }

  @Test
  void aBridgeMakesThemLookAgain() {
    var now = answered(1, NEAR, OVER, 1);
    assertThat(ask(1, NEAR, OVER, now).orElseThrow().met()).isFalse();
    bridge(60);
    now = answered(1, NEAR, OVER, now + 5);
    assertThat(answer.orElseThrow().met()).isTrue();
    assertThat(floods.looked()).isGreaterThan(BANK);
    assertThat(now).isLessThan(60);
  }

  private void crater(BlockPos middle) {
    for (var x = -5; x <= 5; x++)
      for (var z = -5; z <= 5; z++)
        for (var y = -2; y <= 0; y++)
          if (x * x + 4 * y * y + z * z <= 25) ground.set(middle.offset(x, y, z), Block.AIR);
  }

  /** With a crater every five seconds the same answer has to do, or nobody would ever dig. */
  @Test
  void shellingElsewhereDoesNotMakeThemLookAtEverythingAgain() {
    var now = answered(1, NEAR, OVER, 1);
    var looked = floods.looked();
    for (var shell = 1; shell <= 16; shell++) {
      var middle = new BlockPos(20 + 6 * shell, 2, 15 + 2 * shell);
      crater(middle);
      var told = ask(1, NEAR, OVER, now + shell);
      assertThat(told).as("shell %d", shell).isPresent();
      assertThat(told.orElseThrow().met()).isFalse();
    }
    assertThat(floods.looked() - looked).isLessThan(16 * 600);
  }

  /** With a crater between one question and the next, all in the same tick. */
  @Test
  void bringingAnAnswerUpToDateComesOutOfTheSameShare() {
    var now = answered(1, NEAR, OVER, 1) + 5;
    var before = floods.looked();
    var shells = 0;
    while (ask(1, NEAR, OVER, now).isPresent()) {
      assertThat(shells).isLessThan(100);
      crater(new BlockPos(20 + 2 * shells++, 2, 20));
    }
    assertThat(floods.looked() - before).isLessThan(Floods.CELLS_AT_ONCE + 600);
    assertThat(ask(1, NEAR, OVER, now + 1)).as("kept until there is time").isPresent();
    assertThat(floods.begun()).isEqualTo(1);
  }

  /**
   * A post behind a wall 2 thick on a field of 256 by 256, with a hole blown every three ticks and
   * filled in some time later. A look all round takes so long that much has changed by its end.
   */
  @ParameterizedTest
  @ValueSource(ints = {1, 5})
  void heavyShellingDoesNotKeepThemFromFindingOut(int bots) {
    var field =
        BlockGrid.of(
            new GridBounds(new BlockPos(0, 0, 0), 256, 16, 256),
            (x, y, z) -> y < 3 || walled(x, z) ? Block.SOLID : Block.AIR);
    var random = new Random(1);
    var holes = new ArrayDeque<BlockPos>();
    var told = new int[bots];
    var ticks = 400;
    for (var tick = 1; tick <= ticks; tick++) {
      if (tick % 3 == 0) shell(field, holes, random);
      var before = floods.looked();
      for (var bot = tick % 5; bot < bots; bot += 5) if (cutOff(field, bot, tick)) told[bot]++;
      assertThat(floods.looked() - before).isLessThanOrEqualTo(2 * Floods.CELLS_AT_ONCE);
    }
    assertThat(floods.begun()).as("looks").isEqualTo(1);
    assertThat(floods.looked()).isLessThan((long) Floods.CELLS_A_TICK * ticks);
    for (var times : told) assertThat(times).isGreaterThan(ticks / 5 / 2);
  }

  /** Whether {@code bot} is told now that it cannot walk to the post, and by what holds now. */
  private boolean cutOff(BlockGrid field, int bot, long tick) {
    var from = new Vec3(5.5, 3, 5.5 + bot);
    var self = Fixtures.combatant(bot, Fixtures.RED, from);
    var found =
        floods.ask(
            new Pilot.Scene(self, tick, field.publish(), false),
            SearchRequest.of(from, Goal.at(new BlockPos(128, 3, 128))));
    found.ifPresent(reach -> {
      assertThat(reach.met()).isFalse();
      assertThat(reach.holds(field.now())).as("all of it is up to date").isTrue();
    });
    return found.isPresent();
  }

  /** The wall round the post, which is in the middle of a yard. */
  private static boolean walled(int x, int z) {
    var away = Math.max(Math.abs(x - 128), Math.abs(z - 128));
    return away == 7 || away == 8;
  }

  /** Blows a hole somewhere this side of the wall, and fills the oldest in if there are many. */
  private static void shell(BlockGrid field, Deque<BlockPos> holes, Random random) {
    holes.add(new BlockPos(random.nextInt(8, 110), 0, random.nextInt(8, 244)));
    fill(field, holes.getLast(), Block.AIR);
    if (holes.size() > 20) fill(field, holes.remove(), Block.SOLID);
  }

  /** A hole of 5 by 5 to the bottom of the ground, or what was there. */
  private static void fill(BlockGrid field, BlockPos corner, Block block) {
    Boxes.fill(field, corner, corner.offset(4, 2, 4), block);
  }
}
