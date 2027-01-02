package com.shepherdjerred.thestorm.sndbots.domain.map;

/**
 * A block state the curated {@link BlockTable} does not know. Never guessed around: the table is
 * extended instead, so every map bakes from a classification someone has looked at.
 */
public final class UnknownBlockStateException extends IllegalArgumentException {

  private static final long serialVersionUID = 1L;

  public UnknownBlockStateException(String message) {
    super(message);
  }
}
