package com.shepherdjerred.thestorm.landmarks.domain.step;

import java.util.Set;

/**
 * Beat the guards of every hall. They come as soon as somebody enters, and the gate to the next
 * hall stays barred until they have fallen.
 */
public record Halls(String id, Reach reach, Guards guards) implements Step {
  /** The spot in the middle of each hall. */
  public static final String HALL = "hall";

  /** Cells of a doorway that stays barred. */
  public static final String GATE = "gate";

  @Override
  public Set<String> spots() {
    return Set.of(HALL, GATE, Guards.SPOT);
  }
}
