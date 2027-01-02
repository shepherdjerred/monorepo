package com.shepherdjerred.thestorm.war.domain;

/** The two sides of a war. */
public enum Side {
  ATTACKERS,
  DEFENDERS;

  /** The side's name outside this module. */
  public String key() {
    return this == ATTACKERS ? "attackers" : "defenders";
  }

  public Side other() {
    return this == ATTACKERS ? DEFENDERS : ATTACKERS;
  }
}
