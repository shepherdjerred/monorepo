package com.shepherdjerred.thestorm.seasonal.domain;

/** Lower-half door position relative to the main world's spawn block. */
public record Door(int east, int up, int south, String material) {
  public Door {
    if (up < -16 || up > 16 || !material.matches("[A-Z][A-Z_]*_DOOR")) {
      throw new IllegalArgumentException("invalid seasonal door");
    }
  }
}
