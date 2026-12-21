package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.Objects;

/** Lower-half door position relative to the main world's spawn block, with landmark guidance. */
public record Door(int east, int up, int south, String material, String label, String hint) {
  public Door {
    Objects.requireNonNull(label, "label");
    Objects.requireNonNull(hint, "hint");
    if (up < -16 || up > 16 || !material.matches("[A-Z][A-Z_]*_DOOR")) {
      throw new IllegalArgumentException("invalid seasonal door");
    }
  }

  public Door(int east, int up, int south, String material) {
    this(east, up, south, material, "", "");
  }

  /** Display label for {@code /seasonal doors} and markers, falling back to a numbered door. */
  public String displayLabel(int oneBasedIndex) {
    return label.isBlank() ? "Door #" + oneBasedIndex : label;
  }
}
