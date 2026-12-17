package com.shepherdjerred.thestorm.towns.domain.lock;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/** A stopped machine is told once per site per cooldown, to each player it concerns. */
final class TransferAlertsTest {

  private static final String HOPPER = "world 1 64 1 -> world 1 63 1";

  @Test
  void aStuckHopperIsToldOncePerCooldown() {
    var alerts = new TransferAlerts(1000);

    assertThat(alerts.shouldTell(OWNER, HOPPER, 0)).isTrue();
    assertThat(alerts.shouldTell(OWNER, HOPPER, 999)).isFalse();
    assertThat(alerts.shouldTell(OWNER, HOPPER, 1000)).isTrue();
  }

  @Test
  void anotherSiteOrPlayerIsToldAtOnce() {
    var alerts = new TransferAlerts(1000);

    assertThat(alerts.shouldTell(OWNER, HOPPER, 0)).isTrue();
    assertThat(alerts.shouldTell(OWNER, "world 9 64 9 -> world 9 63 9", 1)).isTrue();
    assertThat(alerts.shouldTell(MEMBER, HOPPER, 1)).isTrue();
  }

  @Test
  void leavingForgetsWhatAPlayerWasTold() {
    var alerts = new TransferAlerts(1000);
    alerts.shouldTell(OWNER, HOPPER, 0);

    alerts.forget(OWNER);

    assertThat(alerts.shouldTell(OWNER, HOPPER, 1)).isTrue();
  }

  @Test
  void manySitesStayBoundedAndExpiredOnesAreDropped() {
    var alerts = new TransferAlerts(10);
    for (var site = 0; site < 2000; site++) {
      assertThat(alerts.shouldTell(OWNER, "site " + site, site * 20L)).isTrue();
    }
    assertThat(alerts.shouldTell(OWNER, "site 1999", 1999 * 20L + 5)).isFalse();
  }

  @Test
  void aNegativeCooldownIsRefused() {
    assertThatThrownBy(() -> new TransferAlerts(-1)).isInstanceOf(IllegalArgumentException.class);
  }
}
