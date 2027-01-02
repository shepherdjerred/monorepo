package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.world.Stimulus;
import java.util.ArrayDeque;
import java.util.List;

/** What could be heard over the last few seconds, in the order it happened. */
final class Sounds {

  private static final int FOOTSTEP_TICKS = 10;

  private static final int KEPT_TICKS = 60;

  private final ArrayDeque<Stimulus> heard = new ArrayDeque<>();
  private long sequence;

  void by(Stimulus.Kind kind, SimBody source, long tick) {
    add(Stimulus.by(kind, source.pos, tick, source.id));
  }

  void hit(SimBody attacker, SimBody victim, long tick) {
    add(Stimulus.hit(victim.pos, tick, attacker.id, victim.id));
  }

  private void add(Stimulus sound) {
    sequence++;
    heard.add(
        new Stimulus(
            sound.kind(),
            sound.pos(),
            sound.tick(),
            sound.source(),
            sound.victim(),
            sequence,
            sound.radius()));
  }

  List<Stimulus> at(long tick) {
    while (!heard.isEmpty() && tick - heard.getFirst().tick() > KEPT_TICKS) heard.removeFirst();
    return List.copyOf(heard);
  }

  /**
   * What a body on the ground sounds like after moving {@code moved} blocks this tick: a landing
   * unless it already {@code stood}, and a footstep now and then unless it sneaks.
   */
  void walked(SimBody body, boolean stood, double moved, long tick) {
    if (!stood) by(Stimulus.Kind.LAND, body, tick);
    var every = body.sprinting ? FOOTSTEP_TICKS : 2 * FOOTSTEP_TICKS;
    if (!body.sneaking && tick % every == 0 && moved > 0.03) {
      by(Stimulus.Kind.FOOTSTEP, body, tick);
    }
  }
}
