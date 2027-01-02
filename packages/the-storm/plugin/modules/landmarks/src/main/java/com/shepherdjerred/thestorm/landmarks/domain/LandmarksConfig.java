package com.shepherdjerred.thestorm.landmarks.domain;

import java.time.Duration;
import java.util.HashSet;
import java.util.List;

/**
 * Settings that all landmarks share, from {@code landmarks.json}.
 *
 * @param kinds the landmarks with an event, each with its own file in {@code landmarks/}
 * @param pauses how long events wait
 */
public record LandmarksConfig(
    List<String> kinds, Pauses pauses, Difficulty difficulty, BookDrops bookDrops) {

  public LandmarksConfig {
    kinds = List.copyOf(kinds);
    Checks.that(new HashSet<>(kinds).size() == kinds.size(), "a landmark is listed twice");
  }

  /**
   * How long events wait.
   *
   * @param empty how long everyone must be gone or dead before an event starts over
   * @param rest how long after a win the event can be played again
   */
  public record Pauses(Duration empty, Duration rest) {
    public Pauses {
      Checks.positive("empty", empty);
      Checks.positive("rest", rest);
    }
  }

  public record Difficulty(Crowd crowd, Strength strength) {}
}
