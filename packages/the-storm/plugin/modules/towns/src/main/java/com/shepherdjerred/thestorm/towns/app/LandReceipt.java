package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/** Immutable receipt. Follow previous via TownsStore.landReceipt to see the prior value. */
public record LandReceipt(Key key, Version version, Terms terms) {
  public record Version(UUID operation, UUID actor, Instant at, Optional<UUID> previous) {}

  public record Terms(Optional<Instant> expires, boolean revoked, String reason) {}

  public enum Kind {
    VISITOR,
    BUILDER,
    HOME,
    TRUST,
    REVOKED,
    EMERGENCY
  }

  public record Key(UUID town, UUID target, Kind scope, Optional<ChunkPos> chunk) {}

  public LandReceipt {
    var scope = key.scope();
    if ((scope == Kind.HOME || scope == Kind.TRUST) != key.chunk().isPresent()
        || scope == Kind.REVOKED) throw new IllegalArgumentException("Invalid land scope " + scope);
    if (scope == Kind.EMERGENCY && terms.reason().isBlank())
      throw new IllegalArgumentException("Reason required");
  }

  public UUID town() {
    return key.town();
  }

  public UUID target() {
    return key.target();
  }

  public Kind scope() {
    return key.scope();
  }

  public Optional<ChunkPos> chunk() {
    return key.chunk();
  }

  public UUID operation() {
    return version.operation();
  }

  public UUID actor() {
    return version.actor();
  }

  public Instant at() {
    return version.at();
  }

  public Optional<UUID> previous() {
    return version.previous();
  }

  public Optional<Instant> expires() {
    return terms.expires();
  }

  public boolean revoked() {
    return terms.revoked();
  }

  public String reason() {
    return terms.reason();
  }

  public Kind kind() {
    return revoked() ? Kind.REVOKED : scope();
  }

  public boolean active(Instant now) {
    return !revoked() && expires().map(now::isBefore).orElse(true);
  }
}
