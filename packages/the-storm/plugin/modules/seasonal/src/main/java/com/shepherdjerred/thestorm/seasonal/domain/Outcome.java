package com.shepherdjerred.thestorm.seasonal.domain;

/** One weighted result of opening a door. */
public record Outcome(Kind kind, int weight, Reward reward) {

  public Outcome {
    if (weight < 1) {
      throw new IllegalArgumentException("outcome weight must be positive");
    }
  }

  /** Whether the door played a trick or gave a treat; it only changes the wording. */
  public enum Kind {
    TRICK,
    TREAT
  }
}
