package com.shepherdjerred.thestorm.core.players;

/**
 * The current command was run on behalf of a player. Check before starting an asynchronous lookup
 * or opening a confirmation screen, while the invocation's origin is still known.
 */
public final class DelegatedCommand {
  private static final ScopedValue<Boolean> DELEGATED = ScopedValue.newInstance();

  private DelegatedCommand() {}

  public static boolean active() {
    return DELEGATED.isBound();
  }

  public static void run(Runnable invocation) {
    ScopedValue.where(DELEGATED, true).run(invocation);
  }
}
