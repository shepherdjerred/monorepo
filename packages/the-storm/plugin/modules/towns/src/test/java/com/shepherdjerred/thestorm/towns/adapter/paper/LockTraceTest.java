package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import org.junit.jupiter.api.Test;

final class LockTraceTest {

  @Test
  void aRefusedMoveIsLoggedOnceUntilItsReasonChanges() {
    var trace = new LockTrace();
    var line = LockTrace.move("world 1 2 3 CHEST", "world 1 1 3 HOPPER", "no-placer");

    assertThat(trace.moveOnce("world 1 2 3 -> world 1 1 3", line, "no-placer")).contains(line);
    assertThat(trace.moveOnce("world 1 2 3 -> world 1 1 3", line, "no-placer")).isEmpty();

    var changed = LockTrace.move("world 1 2 3 CHEST", "world 1 1 3 HOPPER", "other-placer");
    assertThat(trace.moveOnce("world 1 2 3 -> world 1 1 3", changed, "other-placer"))
        .contains(changed);
  }

  @Test
  void anAllowedMoveLetsTheNextRefusalLogAgain() {
    var trace = new LockTrace();
    var site = "world 1 2 3 -> world 1 1 3";
    var line = LockTrace.move("world 1 2 3 CHEST", "world 1 1 3 HOPPER", "no-placer");
    assertThat(trace.moveOnce(site, line, "no-placer")).contains(line);

    trace.allowed(site);

    assertThat(trace.moveOnce(site, line, "no-placer")).contains(line);
  }

  @Test
  void refusalNamesMatchTheLog() {
    assertThat(LockTrace.reason(LockAccess.TransferRefusal.OTHER_OWNER)).isEqualTo("other-owner");
    assertThat(LockTrace.reason(LockAccess.TransferRefusal.NO_PLACER)).isEqualTo("no-placer");
    assertThat(LockTrace.reason(LockAccess.TransferRefusal.OTHER_PLACER)).isEqualTo("other-placer");
    assertThat(LockTrace.returned("Carol world 1 2 3 OAK_DOOR", "tile-update-failed"))
        .isEqualTo("lock-return Carol world 1 2 3 OAK_DOOR reason=tile-update-failed");
  }
}
