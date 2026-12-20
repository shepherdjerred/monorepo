package com.shepherdjerred.thestorm.stats.app;

import org.jspecify.annotations.Nullable;

/** Length limits for free-text fields on the stats wire. */
final class WireText {

  private WireText() {}

  static @Nullable String optional(@Nullable String value, int max) {
    return value == null || value.isBlank() ? null : bounded(value, max);
  }

  static String bounded(String value, int max) {
    return value.length() <= max ? value : value.substring(0, max);
  }
}
