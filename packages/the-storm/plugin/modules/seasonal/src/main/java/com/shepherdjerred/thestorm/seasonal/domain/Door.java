package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.Objects;

/** Lower-half door position relative to the main world's spawn block, with landmark guidance. */
public record Door(Offset offset, String material, Guide guide) {

  public record Offset(int east, int up, int south) {}

  public record Guide(String label, String hint) {
    public Guide {
      Objects.requireNonNull(label, "label");
      Objects.requireNonNull(hint, "hint");
    }
  }

  public Door {
    Objects.requireNonNull(offset, "offset");
    Objects.requireNonNull(guide, "guide");
    if (offset.up() < -16 || offset.up() > 16 || !material.matches("[A-Z][A-Z_]*_DOOR")) {
      throw new IllegalArgumentException("invalid seasonal door");
    }
  }

  public Door(int east, int up, int south, String material) {
    this(new Offset(east, up, south), material, new Guide("", ""));
  }

  public int east() {
    return offset.east();
  }

  public int up() {
    return offset.up();
  }

  public int south() {
    return offset.south();
  }

  public String label() {
    return guide.label();
  }

  public String hint() {
    return guide.hint();
  }

  /** Display label for {@code /seasonal doors} and markers, falling back to a numbered door. */
  public String displayLabel(int oneBasedIndex) {
    return guide.label().isBlank() ? "Door #" + oneBasedIndex : guide.label();
  }
}
