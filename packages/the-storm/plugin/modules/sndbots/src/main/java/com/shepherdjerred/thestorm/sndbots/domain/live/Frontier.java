package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.Optional;

/**
 * Chooses where to make for when a search stops short of its goal. Only places it had not yet
 * looked beyond count, whether for want of budget or because more lies outside its window: the rest
 * are either on the way to one of those or a dead end, however near the goal they are.
 */
final class Frontier {
  // How far the body must get for a partial way to be worth setting out on, in blocks.
  private static final int WORTHWHILE = 5;

  // How many ticks of walking are worth one nearer the goal. Tried in turn: the first prefers what
  // is cheap to reach, and is passed over if that leaves the body where it is.
  private static final float[] EAGERNESS = {1.5f, 3, 6, 12};

  private final Records records;
  private final Window window;
  private float eagerness = EAGERNESS[0];

  Frontier(Records records, Window window) {
    this.records = records;
    this.window = window;
  }

  /**
   * The best place to make for while there was more to look at, or {@link Records#NONE}. One near
   * by will do if there is no better: it may be a long walk, or the only way out.
   */
  int open() {
    var chosen = Records.NONE;
    for (var tried : EAGERNESS) {
      eagerness = tried;
      chosen = best();
      if (chosen == Records.NONE || distance(chosen) >= WORTHWHILE) return chosen;
    }
    return chosen;
  }

  private int best() {
    var chosen = Records.NONE;
    var least = Float.POSITIVE_INFINITY;
    for (var record = 0; record < records.count; record++) {
      if (records.closed[record] && !records.leaves[record]) continue;
      if (!records.stands(record)) continue;
      var weight = records.toGo[record] + records.gone[record] / eagerness;
      if (weight < least) {
        least = weight;
        chosen = record;
      }
    }
    return chosen;
  }

  /**
   * What making for {@code chosen} says of everywhere already looked at. Every way on from there
   * leads past some place not looked beyond, and none of those is better than {@code chosen}; so
   * the goal is at least as far as {@code chosen} is, and as {@code chosen} is from the goal. The
   * walk counts for as little here as it did in choosing, which can only make this too low.
   */
  Lessons lessons(int chosen, int nearest) {
    if (chosen == Records.NONE) return Lessons.NONE;
    var near =
        nearest == Records.NONE
            ? Optional.<BlockPos>empty()
            : Optional.of(window.cell(records.cell[nearest]));
    var lessons = new Lessons(records.count, near);
    for (var record = 0; record < records.count; record++) {
      var cell = records.cell[record];
      if (!records.closed[record] || !records.slowest(record)) continue;
      var toGo = records.toGo[chosen] + (records.gone[chosen] - records.gone[record]) / eagerness;
      if (toGo > records.toGo[record])
        lessons.add(Lessons.key(window.x(cell), window.y(cell), window.z(cell)), toGo);
    }
    return lessons;
  }

  /**
   * The place nearest the goal in a straight line, if it is nearer at all: where to wait when there
   * is no way there.
   */
  int nearest(Goal.Guide apart) {
    var chosen = Records.NONE;
    var least = Double.POSITIVE_INFINITY;
    for (var record = 0; record < records.count; record++) {
      var cell = records.cell[record];
      if (!records.stands(record)) continue;
      var far = apart.ticks(window.x(cell), window.y(cell), window.z(cell));
      if (far < least || (far == least && records.gone[record] < records.gone[chosen])) {
        least = far;
        chosen = record;
      }
    }
    if (chosen == Records.NONE || distance(chosen) < 1) return Records.NONE;
    var from = records.cell[0];
    return least < apart.ticks(window.x(from), window.y(from), window.z(from))
        ? chosen
        : Records.NONE;
  }

  private int distance(int record) {
    var from = records.cell[0];
    var to = records.cell[record];
    return Math.max(
        Math.abs(window.y(from) - window.y(to)),
        Math.max(Math.abs(window.x(from) - window.x(to)), Math.abs(window.z(from) - window.z(to))));
  }
}
