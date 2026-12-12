package com.shepherdjerred.thestorm.core.settings.domain;

/**
 * The inclusive bounds of an int setting.
 *
 * @param min the smallest value
 * @param max the largest value
 */
public record SettingRange(int min, int max) {
  public SettingRange {
    if (min >= max) {
      throw new IllegalArgumentException("range min " + min + " must be below max " + max);
    }
  }

  public boolean contains(int value) {
    return value >= min && value <= max;
  }
}
