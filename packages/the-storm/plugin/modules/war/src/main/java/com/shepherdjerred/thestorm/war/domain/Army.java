package com.shepherdjerred.thestorm.war.domain;

/** One side's automatons: a pool that is sent in a few at a time as others fall. */
public final class Army {

  private final int size;
  private final int liveCap;
  private int sent;
  private int fallen;

  /** An army of {@code size}, none at all for a side that is not there. */
  public Army(int size, int liveCap) {
    if (size < 0 || liveCap < 1) throw new IllegalArgumentException("invalid army");
    this.size = size;
    this.liveCap = Math.min(liveCap, size);
  }

  /** How many of a pool of {@code size} fight at once: 10 of 50, rising to 20 of 200. */
  public static int liveCap(int size) {
    return Math.clamp(Math.round(10 + (size - 50) / 15.0), 10, 20);
  }

  public int size() {
    return size;
  }

  public int liveCap() {
    return liveCap;
  }

  public int live() {
    return sent - fallen;
  }

  /** Automatons not yet lost, in the field or waiting. */
  public int left() {
    return size - fallen;
  }

  /** Automatons that have yet to be sent in. */
  public int waiting() {
    return size - sent;
  }

  public boolean canSend() {
    return sent < size && live() < liveCap;
  }

  /** Sends one in, and says which of the pool it is, from 0. */
  public int send() {
    if (!canSend()) throw new IllegalStateException("no automaton can be sent now");
    return sent++;
  }

  public void lose() {
    if (live() == 0) throw new IllegalStateException("no automaton is in the field");
    fallen++;
  }
}
