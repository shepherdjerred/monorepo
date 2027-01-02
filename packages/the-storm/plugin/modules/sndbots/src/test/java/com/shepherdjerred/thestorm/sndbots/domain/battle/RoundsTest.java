package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Set;
import org.junit.jupiter.api.Test;

final class RoundsTest {

  private static final int SIDE = 16;

  private static Rounds rounds() {
    var chunks = new ArrayList<Cell>();
    for (var x = 0; x < SIDE; x++) {
      for (var z = 0; z < SIDE; z++) chunks.add(new Cell(x, z));
    }
    return new Rounds(chunks);
  }

  @Test
  void chunksNearBotsAreSeenEveryTwoSeconds() {
    var rounds = rounds();
    var bots = Set.of(new Cell(3, 3), new Cell(12, 8));
    var last = new HashMap<Cell, Long>();
    for (var tick = 0L; tick < 400; tick++) {
      for (var chunk : rounds.next(bots, tick)) last.put(chunk, tick);
      if (tick < 50) continue;
      for (var bot : bots) {
        for (var dx = -1; dx <= 1; dx++) {
          assertThat(last.get(new Cell(bot.x() + dx, bot.z()))).isGreaterThanOrEqualTo(tick - 50);
        }
      }
    }
  }

  @Test
  void everyOtherChunkGetsATurnHoweverManyBotsThereAre() {
    var rounds = rounds();
    var bots = new HashSet<Cell>();
    for (var z = 0; z < SIDE; z++) {
      for (var x = 0; x < SIDE - 3; x++) bots.add(new Cell(x, z));
    }
    var seen = new HashSet<Cell>();
    for (var tick = 0L; tick < 60; tick++) {
      var turn = rounds.next(bots, tick);
      assertThat(turn).hasSizeLessThanOrEqualTo(Rounds.PER_TURN);
      seen.addAll(turn);
    }
    for (var z = 0; z < SIDE; z++) assertThat(seen).contains(new Cell(SIDE - 1, z));
  }

  @Test
  void nothingIsSeenAgainBeforeItIsDue() {
    var rounds = rounds();
    for (var tick = 0L; tick < SIDE * SIDE; tick++) rounds.next(Set.of(), tick);
    assertThat(rounds.next(Set.of(), SIDE * SIDE)).isEmpty();
  }
}
