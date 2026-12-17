package com.shepherdjerred.thestorm.sndbots.sim;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.BLUE;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.difficulty.LeverCurves;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Style;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import java.util.EnumMap;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

/**
 * The superhuman reflexes cheat is worth it: on open ground a bot playing every lever at its cheat
 * limit wins at least half of its sword duels against the strongest fair bot (skill 1.0), and more
 * than twice as many as it loses, whichever side it starts on. A duel still going at the tick limit
 * counts for neither.
 */
@Tag("simulation")
final class SuperhumanDuelTest {

  private static final int SEEDS = 20;
  private static final int LIMIT_TICKS = 1200;
  private static final Style STYLE = new Style(0.5, 0.5, 0.6, 0.5);

  private enum Outcome {
    CHEATER,
    FAIR,
    NEITHER
  }

  @Test
  void aSuperhumanBotWinsFarMoreDuelsThanTheStrongestFairBot() {
    var outcomes = new EnumMap<Outcome, Integer>(Outcome.class);
    for (var seed = 1L; seed <= SEEDS; seed++) {
      outcomes.merge(duel(seed), 1, Integer::sum);
    }
    var cheaterWins = outcomes.getOrDefault(Outcome.CHEATER, 0);
    var fairWins = outcomes.getOrDefault(Outcome.FAIR, 0);
    assertThat(cheaterWins)
        .as("superhuman won %d and the fair bot %d of %d duels", cheaterWins, fairWins, SEEDS)
        .isGreaterThanOrEqualTo(SEEDS / 2)
        .isGreaterThan(2 * fairWins);
  }

  /** One duel; the cheater swaps sides every seed, so neither the side nor the spawn decides it. */
  private static Outcome duel(long seed) {
    var world = Brawl.world(ContactFightTest.FIELD, seed);
    var random = new SplittableRandom(seed * 17);
    var redAt = new Vec3(24.5 + random.nextInt(8), 1, 20.5 + random.nextInt(8));
    var angle = random.nextDouble() * 2 * Math.PI;
    var blueAt = redAt.plus(new Vec3(Math.cos(angle) * 8, 0, Math.sin(angle) * 8));
    var fair = LeverCurves.at(1);
    var superhuman = LeverCurves.cheating(fair);
    var cheaterRed = seed % 2 == 0;
    var red =
        world.addBot(
            new SimWorld.Spawn(1, RED, Kit.TROOPER, redAt), cheaterRed ? superhuman : fair, STYLE);
    var blue =
        world.addBot(
            new SimWorld.Spawn(2, BLUE, Kit.TROOPER, blueAt),
            cheaterRed ? fair : superhuman,
            STYLE);
    Brawl.face(red, blue);
    Brawl.face(blue, red);
    for (var tick = 0; tick < LIMIT_TICKS && red.alive && blue.alive; tick++) world.step();
    var cheater = cheaterRed ? red : blue;
    var honest = cheaterRed ? blue : red;
    if (cheater.alive == honest.alive) return Outcome.NEITHER;
    return cheater.alive ? Outcome.CHEATER : Outcome.FAIR;
  }
}
