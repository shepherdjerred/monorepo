package com.shepherdjerred.thestorm.sndbots.sim;

/** What a block of the lab is made of, by vanilla's numbers. */
public enum Matter {
  /** What nobody breaks: bedrock, water, and nothing at all. */
  FAST(-1, false, false),
  EARTH(0.5, true, false),
  TURF(0.6, true, false),
  STONE(2, true, true),
  TIMBER(2, true, false),
  GLASS(0.3, false, false),
  LEAVES(0.2, false, false);

  private final double hardness;
  private final boolean suited;
  private final boolean stubborn;

  Matter(double hardness, boolean suited, boolean stubborn) {
    this.hardness = hardness;
    this.suited = suited;
    this.stubborn = stubborn;
  }

  double hardness() {
    return hardness;
  }

  /** Whether a pickaxe, a shovel or an axe is made for it. */
  boolean suited() {
    return suited;
  }

  /** Whether a bare hand gets nothing out of it, and so takes far longer. */
  boolean stubborn() {
    return stubborn;
  }
}
