package com.shepherdjerred.thestorm.core.ui.dialog;

/**
 * A whole-number slider.
 *
 * @param label the slider's label, which Bedrock shows beside it
 * @param min the smallest value
 * @param max the largest value
 * @param initial where the slider starts
 */
public record Slider(String label, int min, int max, int initial) {
  public Slider {
    if (label.isBlank() || min >= max || initial < min || initial > max) {
      throw new IllegalArgumentException("invalid slider " + label + " " + min + ".." + max);
    }
  }

  /** Whether a submitted value is a whole number this slider can produce. */
  public boolean accepts(float value) {
    return !Float.isNaN(value) && value >= min && value <= max && value == Math.round(value);
  }
}
