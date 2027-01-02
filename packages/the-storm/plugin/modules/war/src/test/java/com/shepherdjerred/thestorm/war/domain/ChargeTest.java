package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

final class ChargeTest {

  private static final Toll GOOD = new Toll(0, 1);
  private static final Toll BAD = new Toll(2, 1);

  private final Charge charge = new Charge(1);

  private Charge.Change step(boolean beside, Toll toll) {
    return charge.step(() -> beside, () -> toll, 0.5);
  }

  @Test
  void itIsLitOnlyBesideAnEnemyAndWhenWorthIt() {
    assertThat(step(false, GOOD)).isEqualTo(Charge.Change.NONE);
    assertThat(step(true, BAD)).isEqualTo(Charge.Change.NONE);
    assertThat(charge.burning()).isFalse();
    assertThat(step(true, GOOD)).isEqualTo(Charge.Change.LIT);
    assertThat(charge.burning()).isTrue();
  }

  @Test
  void onceLitItBurnsDownEvenIfTheEnemyRuns() {
    step(true, GOOD);
    assertThat(step(false, GOOD)).isEqualTo(Charge.Change.BURNING);
    assertThat(step(false, GOOD)).isEqualTo(Charge.Change.BLOWN);
    assertThat(charge.burning()).isFalse();
  }

  @Test
  void itIsPutOutAmongFriendsAndMayBeLitAgain() {
    step(true, GOOD);
    step(true, BAD);
    assertThat(step(true, BAD)).isEqualTo(Charge.Change.PUT_OUT);
    assertThat(charge.burning()).isFalse();
    assertThat(step(true, GOOD)).isEqualTo(Charge.Change.LIT);
    assertThat(step(true, GOOD)).isEqualTo(Charge.Change.BURNING);
  }
}
