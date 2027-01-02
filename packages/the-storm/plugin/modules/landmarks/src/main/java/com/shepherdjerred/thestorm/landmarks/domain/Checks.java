package com.shepherdjerred.thestorm.landmarks.domain;

import java.time.Duration;

/** Rules for values in the settings files. */
public final class Checks {

  private Checks() {}

  public static void that(boolean valid, String rule) {
    if (!valid) throw new IllegalArgumentException(rule);
  }

  public static void positive(String name, double value) {
    that(Double.isFinite(value) && value > 0, name + " must be above 0: " + value);
  }

  public static void share(String name, double value) {
    that(value >= 0 && value <= 1, name + " must be 0 to 1: " + value);
  }

  public static void positive(String name, Duration value) {
    that(value.isPositive(), name + " must be above 0: " + value);
  }
}
