package com.shepherdjerred.thestorm.war.lab;

/**
 * The time automatons spent alive and the blocks they moved.
 *
 * @param alive automaton-seconds alive
 * @param dug blocks broken
 * @param built blocks placed
 * @param needless how many of both by one that could have gone where it was sent on foot
 */
record Toil(double alive, int dug, int built, int needless) {

  static final Toil NONE = new Toil(0, 0, 0, 0);

  Toil plus(Toil other) {
    return new Toil(
        alive + other.alive, dug + other.dug, built + other.built, needless + other.needless);
  }
}
