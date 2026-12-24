package com.shepherdjerred.thestorm;

/** Carries the frozen main thread's stack to Errors; nothing throws it. */
final class MainThreadStall extends RuntimeException {
  private static final long serialVersionUID = 1L;

  MainThreadStall(StackTraceElement[] stack) {
    super("The server's main thread stopped responding", null, false, true);
    setStackTrace(stack);
  }
}
