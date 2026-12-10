package com.shepherdjerred.thestorm.seasonal.domain;

/** One collectible: the block position it floats in. */
public record HuntItem(String id, String world, int x, int y, int z) {
  public HuntItem {
    if (!id.matches("[a-z0-9][a-z0-9_]{0,31}")) {
      throw new IllegalArgumentException("invalid hunt item id: " + id);
    }
    if (world.isBlank()) {
      throw new IllegalArgumentException("hunt item world must not be blank");
    }
    if (y < -64 || y > 319) {
      throw new IllegalArgumentException("hunt item y must be inside the world");
    }
  }
}
