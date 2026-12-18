package com.shepherdjerred.thestorm.sndbots.domain.difficulty;

import java.util.Locale;

/**
 * The ten knobs that make a bot stronger or weaker. Each has a human-like range, whose ends the
 * skill curves run between, and a cheat limit past its best end that only a bot with superhuman
 * reflexes reaches ({@link LeverCurves#cheating}).
 */
public enum Lever {
  /** How long after something happens the bot reacts to it. Lower is better. */
  REACTION_MS(150, 450, true, 0.85, 50),
  /** The standing deviation of the aim error. Lower is better. */
  AIM_ERROR_DEG(0.5, 6, true, 1.3, 0.05),
  /** How fast the view can turn. */
  TURN_RATE_DEG_PER_TICK(8, 45, false, 1.0, 180),
  /** Clicks per second when meleeing. */
  CPS(5, 12, false, 1.0, 20),
  /** How well target motion is predicted, 0 none to 1 perfect. */
  PREDICTION_QUALITY(0, 1, false, 1.0, 1),
  /** Softmax temperature when choosing options. Lower is sharper. */
  DECISION_TEMPERATURE(0.05, 1, true, 1.0, 0.01),
  /** How far away enemies can be noticed, in blocks. */
  AWARENESS_RADIUS(24, 64, false, 1.0, 96),
  /** How promptly and reliably sightings reach teammates, 0..1. */
  COORDINATION(0, 1, false, 1.0, 1),
  /** W-taps, strafing and clean fuse work, 0..1. */
  TECHNIQUE(0, 1, false, 1.2, 1),
  /** Willingness to take fights, 0..1. A style, not a skill: cheating leaves it alone. */
  AGGRESSION(0, 1, false, 1.0, 1);

  private final double min;
  private final double max;
  private final boolean lowerIsBetter;
  private final double curveExponent;
  private final double cheatLimit;

  Lever(double min, double max, boolean lowerIsBetter, double curveExponent, double cheatLimit) {
    this.min = min;
    this.max = max;
    this.lowerIsBetter = lowerIsBetter;
    this.curveExponent = curveExponent;
    this.cheatLimit = cheatLimit;
  }

  /** The low end of the human-like range. */
  public double min() {
    return min;
  }

  /** The high end of the human-like range. */
  public double max() {
    return max;
  }

  /** The width of the human-like range. */
  public double range() {
    return max - min;
  }

  /** Whether a smaller value makes the bot stronger. */
  public boolean lowerIsBetter() {
    return lowerIsBetter;
  }

  /** The exponent shaping how this lever responds to skill; values above one back-load it. */
  public double curveExponent() {
    return curveExponent;
  }

  /** The value at the weak end of the range. */
  public double worst() {
    return lowerIsBetter ? max : min;
  }

  /** The value at the strong end of the human-like range. */
  public double best() {
    return lowerIsBetter ? min : max;
  }

  /**
   * The value at the strong end for a bot with superhuman reflexes: at or past {@link #best()},
   * such as a one-tick reaction or 20 clicks a second.
   */
  public double cheatLimit() {
    return cheatLimit;
  }

  /** The configuration key of this lever: lower camel case, such as {@code reactionMs}. */
  public String key() {
    var lower = name().toLowerCase(Locale.ROOT);
    var builder = new StringBuilder(lower.length());
    var upperNext = false;
    for (var i = 0; i < lower.length(); i++) {
      var c = lower.charAt(i);
      if (c == '_') {
        upperNext = true;
      } else {
        builder.append(upperNext ? Character.toUpperCase(c) : c);
        upperNext = false;
      }
    }
    return builder.toString();
  }

  /** The lever with configuration key {@code key}; an unknown key is an error. */
  public static Lever byKey(String key) {
    for (var lever : values()) {
      if (lever.key().equals(key)) {
        return lever;
      }
    }
    throw new IllegalArgumentException("unknown lever: " + key);
  }

  /** {@code value} if it is inside this lever's human-like range, otherwise an error. */
  public double check(double value) {
    if (!(value >= min && value <= max)) {
      throw new IllegalArgumentException(key() + " must be " + min + ".." + max + ": " + value);
    }
    return value;
  }

  /**
   * {@code value} if a bot with superhuman reflexes may play it, from the worst end to the cheat
   * limit, otherwise an error.
   */
  public double checkCheating(double value) {
    var low = Math.min(min, cheatLimit);
    var high = Math.max(max, cheatLimit);
    if (!(value >= low && value <= high)) {
      throw new IllegalArgumentException(
          key() + " must be " + low + ".." + high + " when cheating: " + value);
    }
    return value;
  }

  /** {@code value} clamped into the human-like range. */
  public double clamp(double value) {
    return Math.clamp(value, min, max);
  }
}
