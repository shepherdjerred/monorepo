package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import java.util.Arrays;

/** The steps out of one cell, in flat arrays that are filled again for the next cell. */
public final class Moves {
  private int count;
  private int[] x = new int[64];
  private int[] y = new int[64];
  private int[] z = new int[64];
  private Hop[] hop = new Hop[64];
  private float[] cost = new float[64];
  private int[] damage = new int[64];

  void clear() {
    count = 0;
  }

  /** Adds a step to a cell; {@link #by} says how it is made. */
  void to(int toX, int toY, int toZ) {
    if (count == x.length) grow();
    x[count] = toX;
    y[count] = toY;
    z[count] = toZ;
  }

  void by(Hop how, float ticks, int health) {
    hop[count] = how;
    cost[count] = ticks;
    damage[count] = health;
    count++;
  }

  private void grow() {
    var size = count * 2;
    x = Arrays.copyOf(x, size);
    y = Arrays.copyOf(y, size);
    z = Arrays.copyOf(z, size);
    hop = Arrays.copyOf(hop, size);
    cost = Arrays.copyOf(cost, size);
    damage = Arrays.copyOf(damage, size);
  }

  public int count() {
    return count;
  }

  public int x(int move) {
    return x[move];
  }

  public int y(int move) {
    return y[move];
  }

  public int z(int move) {
    return z[move];
  }

  public Hop hop(int move) {
    return hop[move];
  }

  /** Server ticks, on the scale of {@link TraversalCosts}. */
  public float cost(int move) {
    return cost[move];
  }

  /** The most health the landing takes. */
  public int damage(int move) {
    return damage[move];
  }
}
