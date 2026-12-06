package com.shepherdjerred.thestorm.shards.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.shards.app.ShardUpgrades.Attempt;
import com.shepherdjerred.thestorm.shards.app.ShardUpgrades.Outcome;
import com.shepherdjerred.thestorm.shards.app.ShardUpgrades.Upgrade;
import java.util.ArrayList;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class ShardUpgradesTest {

  private static final UUID ALICE = new UUID(0, 1);

  @Test
  void notifiesUpgradeAndAttemptListenersIndependently() {
    var bus = new ShardUpgrades();
    var upgrades = new ArrayList<Upgrade>();
    var attempts = new ArrayList<Attempt>();
    bus.subscribe(upgrades::add);
    bus.subscribeAttempts(attempts::add);

    var attempt = new Attempt(ALICE, "DIAMOND_SWORD", 1, 2, Outcome.FAILED, 2, "world");
    bus.reached(ALICE, 1);
    bus.recordedAttempt(attempt);

    assertThat(upgrades).containsExactly(new Upgrade(ALICE, 1));
    assertThat(attempts).containsExactly(attempt);
  }

  @Test
  void validatesAttemptBounds() {
    assertThatThrownBy(() -> new Attempt(ALICE, "DIAMOND_SWORD", -1, 1, Outcome.UPGRADED, 1, "w"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Attempt(ALICE, "DIAMOND_SWORD", 5, 5, Outcome.UPGRADED, 1, "w"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Attempt(ALICE, "DIAMOND_SWORD", 0, 0, Outcome.UPGRADED, 1, "w"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Attempt(ALICE, "DIAMOND_SWORD", 4, 6, Outcome.UPGRADED, 1, "w"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Attempt(ALICE, "DIAMOND_SWORD", 0, 1, Outcome.UPGRADED, -1, "w"))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
