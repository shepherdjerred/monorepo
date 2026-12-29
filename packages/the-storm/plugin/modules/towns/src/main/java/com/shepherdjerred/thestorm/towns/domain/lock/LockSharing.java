package com.shepherdjerred.thestorm.towns.domain.lock;

import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** A settlement's identity is captured at grant time. Membership is checked again on each use. */
public record LockSharing(boolean onlyMe, Groups groups, Map<UUID, Instant> expiries, Shape shape) {

  /** Pre-migration locks have no recorded block kind. Never load a chunk to guess it. */
  public enum Shape {
    UNKNOWN,
    CHEST,
    OTHER
  }

  public LockSharing(boolean onlyMe, Groups groups, Map<UUID, Instant> expiries) {
    this(onlyMe, groups, expiries, Shape.UNKNOWN);
  }

  public LockSharing at(Shape block) {
    return new LockSharing(onlyMe, groups, expiries, block);
  }

  public record Groups(Optional<UUID> town, Optional<UUID> nation, boolean townMove) {
    public static final Groups NONE = new Groups(Optional.empty(), Optional.empty(), false);

    public Groups {
      if (townMove && town.isEmpty()) {
        throw new IllegalArgumentException("Moving shared equipment requires a town");
      }
    }
  }

  public static final LockSharing DEFAULT = new LockSharing(false, Groups.NONE, Map.of());
  public static final LockSharing ONLY_ME = new LockSharing(true, Groups.NONE, Map.of());

  public LockSharing {
    expiries = Map.copyOf(expiries);
    if (onlyMe && (!groups.equals(Groups.NONE) || !expiries.isEmpty())) {
      throw new IllegalArgumentException("An Only me lock cannot carry a share");
    }
  }

  public LockSharing town(Optional<UUID> town, boolean move) {
    return new LockSharing(false, new Groups(town, groups.nation(), move), expiries, shape);
  }

  public LockSharing nation(Optional<UUID> nation) {
    return new LockSharing(
        false, new Groups(groups.town(), nation, groups.townMove()), expiries, shape);
  }

  public LockSharing until(UUID player, Optional<Instant> expiry) {
    var deadlines = new HashMap<>(expiries);
    expiry.ifPresentOrElse(value -> deadlines.put(player, value), () -> deadlines.remove(player));
    return new LockSharing(onlyMe, groups, deadlines, shape);
  }

  public boolean active(UUID player, Instant now) {
    var expiry = expiries.get(player);
    return expiry == null || now.isBefore(expiry);
  }
}
