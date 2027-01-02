package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.time.Duration;

/** The one idea of a mob. */
public sealed interface Trait {

  /** Nothing special. */
  record Plain() implements Trait {}

  /**
   * Its hits hold a player in place.
   *
   * @param held how long
   */
  record Rooting(Duration held) implements Trait {
    public Rooting {
      Checks.positive("held", held);
    }
  }

  /**
   * Plates of bark: each hit breaks one, however hard it is, and an axe breaks two. Only then can
   * it be hurt.
   */
  record Barked(int plates) implements Trait {
    public Barked {
      Checks.that(plates >= 1 && plates <= 12, "plates must be 1 to 12: " + plates);
    }
  }

  /**
   * Heals the others near it.
   *
   * @param share of their health every second
   */
  record Mending(double share, double radius) implements Trait {
    public Mending {
      Checks.share("share", share);
      Checks.positive("radius", radius);
    }
  }

  /**
   * Calls young out of the burrows.
   *
   * @param mob which mob of the same step they are
   * @param young how many at a time
   */
  record Brooding(Duration every, String mob, int young) implements Trait {
    public Brooding {
      Checks.positive("every", every);
      Checks.that(young >= 1 && young <= 10, "young must be 1 to 10: " + young);
    }
  }
}
