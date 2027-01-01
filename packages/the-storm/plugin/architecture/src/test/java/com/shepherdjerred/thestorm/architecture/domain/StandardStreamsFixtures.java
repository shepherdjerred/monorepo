package com.shepherdjerred.thestorm.architecture.domain;

/** Synthetic {@code ..domain..} test fixtures for {@code NO_STANDARD_STREAMS_IN_DOMAIN_OR_APP}. */
public final class StandardStreamsFixtures {
  private StandardStreamsFixtures() {}

  public static final class WritesStdout {
    public void emit(String message) {
      System.out.println(message);
    }
  }

  public static final class WritesStderr {
    public void emit(String message) {
      System.err.println(message);
    }
  }

  public static final class PureDomain {
    public String format(String message) {
      return "[" + message + "]";
    }
  }
}
