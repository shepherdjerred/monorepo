package com.shepherdjerred.thestorm.sndbots.sim;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.LeverCurves;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Bodies of a simulated battle on a single block in the middle of nothing. */
final class SimMoverTest {

  private static final BlockPos LEDGE = new BlockPos(8, 8, 8);

  private final BlockGrid blocks = new BlockGrid(new GridBounds(new BlockPos(0, 0, 0), 16, 16, 16));
  private final SimMover mover = new SimMover(blocks);

  private SimFighter at(double x, double y) {
    var personality = Fixtures.personality("ash", "Ash_42", 0.5);
    var profile =
        new BotProfile(
            new CombatantId(0),
            0,
            personality.id(),
            Fixtures.RED,
            Kit.BERSERKER,
            LeverCurves.at(0.5),
            personality.style(),
            personality.roles(),
            personality.archetype(),
            personality.quirks(),
            Set.of());
    var bot = new SimFighter(new UUID(0, 0), "red", profile, 1);
    bot.live(new Vec3(x, y, 8.5));
    return bot;
  }

  /** How high {@code bot} gets by jumping. */
  private double jumps(SimFighter bot) {
    var from = bot.body.pos.y();
    var highest = from;
    mover.jump(bot, 1);
    for (var tick = 1; tick < 8; tick++) {
      mover.settle(bot, tick);
      highest = Math.max(highest, bot.body.pos.y());
    }
    return highest - from;
  }

  @Test
  void aBodyWithAQuarterOfABlockUnderItsFootJumpsOffALedge() {
    blocks.set(LEDGE, Block.SOLID);
    assertThat(jumps(at(9.05, 9))).isGreaterThan(1.2);
    assertThat(jumps(at(9.35, 9))).isZero();
  }

  @Test
  void aBodyOnASlabOrAFenceStandsAsHighAsItIs() {
    blocks.set(LEDGE, new Block(BlockShape.SLAB_BOTTOM, false, false, 0));
    var bot = at(8.5, 9);
    for (var tick = 1; tick < 10; tick++) mover.settle(bot, tick);
    assertThat(bot.body.pos.y()).isEqualTo(8.5);
    assertThat(mover.stands(bot.body)).isTrue();
    assertThat(jumps(bot)).isGreaterThan(1.2);

    blocks.set(LEDGE, new Block(BlockShape.FENCE, false, false, 0));
    bot = at(8.5, 10);
    for (var tick = 1; tick < 10; tick++) mover.settle(bot, tick);
    assertThat(bot.body.pos.y()).isEqualTo(9.5);
    assertThat(jumps(bot)).isGreaterThan(1.2);
  }

  @Test
  void aFallHurtsByWholeBlocksAsTheServerCountsThem() {
    blocks.set(LEDGE.offset(0, -8, 0), Block.SOLID);
    assertThat(hurtBy(4.0)).isEqualTo(1);
    assertThat(hurtBy(7.0)).isEqualTo(4);
    assertThat(hurtBy(7.9)).isEqualTo(4);
    assertThat(hurtBy(8.0)).isEqualTo(5);
  }

  private double hurtBy(double fall) {
    var bot = at(8.5, 1 + fall);
    var health = bot.body.health;
    for (var tick = 1; tick < 40; tick++) mover.settle(bot, tick);
    assertThat(bot.body.pos.y()).isEqualTo(1);
    return health - bot.body.health;
  }
}
