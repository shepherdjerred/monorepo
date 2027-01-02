package com.shepherdjerred.thestorm.landmarks.domain.step;

import java.time.Duration;
import java.time.Instant;

/** Which wave it is, and when the next one comes. */
public final class WaveClock {

  /** What to do now. */
  public enum Cue {
    WAIT,
    /** Bring the wave {@link #wave()}. */
    SEND,
    /** Every wave is beaten. */
    DONE
  }

  private final int waves;
  private final Duration pause;
  private Instant next;
  private int wave = -1;

  public WaveClock(int waves, Duration pause, Instant now) {
    this.waves = waves;
    this.pause = pause;
    next = now.plus(pause);
  }

  /** The wave in progress or beaten last; -1 before the first. */
  public int wave() {
    return wave;
  }

  /**
   * Says what to do now.
   *
   * @param living how many mobs of the event are left
   */
  public Cue look(int living, Instant now) {
    if (living > 0) {
      next = now.plus(pause);
      return Cue.WAIT;
    }
    if (wave + 1 >= waves) return Cue.DONE;
    if (now.isBefore(next)) return Cue.WAIT;
    wave++;
    next = now.plus(pause);
    return Cue.SEND;
  }
}
