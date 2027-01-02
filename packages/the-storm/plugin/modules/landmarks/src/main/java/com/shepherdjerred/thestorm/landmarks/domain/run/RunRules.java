package com.shepherdjerred.thestorm.landmarks.domain.run;

import java.time.Duration;

/**
 * The timing of an event.
 *
 * @param steps how many steps the event has
 * @param empty how long everyone must be gone or dead before it starts over
 * @param rest how long it rests after a win
 */
public record RunRules(int steps, Duration empty, Duration rest) {
  public RunRules {
    if (steps < 1) throw new IllegalArgumentException("an event needs a step");
  }
}
