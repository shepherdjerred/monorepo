package com.shepherdjerred.thestorm.skygear.domain;

/** A block position. */
public record Cell(int x, int y, int z) {

  public Cell plus(int dx, int dy, int dz) {
    return new Cell(x + dx, y + dy, z + dz);
  }

  public double distance(Cell other) {
    return Math.sqrt(
        Math.pow((double) x - other.x, 2)
            + Math.pow((double) y - other.y, 2)
            + Math.pow((double) z - other.z, 2));
  }

  public int chunkX() {
    return x >> 4;
  }

  public int chunkZ() {
    return z >> 4;
  }
}
