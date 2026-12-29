package com.shepherdjerred.thestorm.core.players;

import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;

/** Staff assistance is bounded to a named account and one explicitly selected grant. */
@FunctionalInterface
public interface AccessSupport {
  enum Area {
    FRIEND,
    LOCK,
    CLAIM
  }

  enum Operation {
    REVOKE,
    OVERRIDE,
    GRANT,
    EXTEND,
    UNDO
  }

  record Intent(Operation operation, java.time.Instant when) {
    public boolean timed() {
      return operation == Operation.GRANT || operation == Operation.EXTEND;
    }

    public Optional<java.time.Instant> until(
        boolean existing, Optional<java.time.Instant> previous) {
      if (operation == Operation.GRANT && !existing)
        return Optional.of(when.plus(java.time.Duration.ofDays(1)));
      if (operation == Operation.EXTEND && existing)
        return previous.filter(when::isBefore).map(time -> time.plus(java.time.Duration.ofDays(1)));
      return Optional.empty();
    }
  }

  record Account(UUID id, String name) {}

  record Target(Area area, UUID owner, Account subject, String scope) {
    public UUID other() {
      return subject.id();
    }

    public String account() {
      return subject.name();
    }
  }

  /** Revision is an immutable gameplay snapshot. It must never be logged or shown to players. */
  record Change(String before, String after) {}

  record Snapshot(Target target, String place, Change change, Object revision) {
    public String before() {
      return change.before();
    }

    public String after() {
      return change.after();
    }
  }

  /** Build an inverse only after the change has been published. An unsafe inverse is absent. */
  record Plan(
      Snapshot snapshot,
      Optional<Supplier<CompletableFuture<Boolean>>> apply,
      Optional<Supplier<Optional<Plan>>> inverse) {
    public static Plan inspect(Snapshot snapshot) {
      return new Plan(snapshot, Optional.empty(), Optional.empty());
    }
  }

  Optional<Plan> inspect(Target target, Intent intent);

  @FunctionalInterface
  interface Friend extends AccessSupport {}

  @FunctionalInterface
  interface Lock extends AccessSupport {}

  @FunctionalInterface
  interface Claim extends AccessSupport {}
}
