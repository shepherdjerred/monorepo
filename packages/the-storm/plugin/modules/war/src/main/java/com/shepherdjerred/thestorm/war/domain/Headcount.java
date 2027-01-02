package com.shepherdjerred.thestorm.war.domain;

/** How many fighters of each side stand in a chunk, humans and automatons alike. */
public record Headcount(int attackers, int defenders) {

  public static final Headcount NOBODY = new Headcount(0, 0);

  public int of(Side side) {
    return side == Side.ATTACKERS ? attackers : defenders;
  }

  public Headcount plus(Side side) {
    return side == Side.ATTACKERS
        ? new Headcount(attackers + 1, defenders)
        : new Headcount(attackers, defenders + 1);
  }
}
