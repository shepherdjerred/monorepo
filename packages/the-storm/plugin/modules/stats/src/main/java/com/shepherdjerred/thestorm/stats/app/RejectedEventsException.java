package com.shepherdjerred.thestorm.stats.app;

import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/** storm-stats refused a batch and named the events that break its contract. */
public final class RejectedEventsException extends RuntimeException {
  private static final long serialVersionUID = 1L;

  private final transient Map<UUID, String> reasons;

  /**
   * @param reasons why each refused event is invalid, by event ID
   */
  public RejectedEventsException(Map<UUID, String> reasons) {
    super("storm-stats refused " + reasons.size() + " invalid events");
    this.reasons = Map.copyOf(reasons);
  }

  public Map<UUID, String> reasons() {
    return reasons;
  }

  /** The rejection behind {@code failure}, which futures may have wrapped. */
  static Optional<RejectedEventsException> in(@Nullable Throwable failure) {
    for (var cause = failure; cause != null; cause = cause.getCause()) {
      if (cause instanceof RejectedEventsException rejected) {
        return Optional.of(rejected);
      }
    }
    return Optional.empty();
  }
}
