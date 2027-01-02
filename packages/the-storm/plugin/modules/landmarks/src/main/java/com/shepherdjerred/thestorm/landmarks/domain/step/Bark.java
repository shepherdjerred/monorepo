package com.shepherdjerred.thestorm.landmarks.domain.step;

/** The plates left on a barked mob. */
public record Bark(int plates) {

  /** After one more hit. */
  public Bark hit(boolean axe) {
    return new Bark(Math.max(0, plates - (axe ? 2 : 1)));
  }

  /** Whether the next hit reaches the mob. */
  public boolean gone() {
    return plates == 0;
  }
}
