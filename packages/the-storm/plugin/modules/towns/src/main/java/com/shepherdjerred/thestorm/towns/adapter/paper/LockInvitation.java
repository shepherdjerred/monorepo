package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;

/** Explicit open, move or management, optionally with one absolute deadline per review. */
record LockInvitation(PlayerRef target, Optional<LockGrant> grant, Optional<Duration> duration)
    implements RoomEdit {
  Optional<Instant> deadline(Instant now) {
    return duration.map(now::plus);
  }

  @Override
  public Lock change(Lock lock, Optional<Instant> until) {
    return grant
        .map(value -> lock.withTrust(target.id(), value, until))
        .orElseGet(() -> lock.withoutTrust(target.id()));
  }

  @Override
  public String description() {
    var action = grant.map(LockInvitation::label).orElseGet(TownsCopy::workshopRemoves);
    if (grant.isEmpty()) return action + " · " + target.name();
    var period = duration.map(LockInvitation::time).orElseGet(TownsCopy::workshopKeep);
    return TownsCopy.workshopChoice(target.name(), action, period)
        + (grant.equals(Optional.of(LockGrant.MANAGE)) ? "\n" + TownsCopy.workshopMoveNote() : "");
  }

  static String label(LockGrant grant) {
    return switch (grant) {
      case USE -> TownsCopy.workshopOpensOnly();
      case MANAGE -> TownsCopy.workshopMoves();
      case ADMIN -> TownsCopy.workshopManages();
    };
  }

  static String time(Duration duration) {
    return duration.equals(Duration.ofDays(1))
        ? TownsCopy.workshopDay()
        : TownsCopy.workshopHalfHour();
  }
}
