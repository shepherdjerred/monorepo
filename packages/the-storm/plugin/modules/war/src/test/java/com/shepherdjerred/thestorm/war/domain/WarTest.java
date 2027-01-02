package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class WarTest {

  private static final Tile TILE = new Tile(0, 0);

  private static War war(Army attackers) {
    return new War(
        new Conquest(List.of(TILE), List.of(TILE), 20, 0.5), attackers, new Army(1, 1), 60);
  }

  @Test
  void anArmySendsItsPoolInAFewAtATime() {
    var army = new Army(3, 2);
    assertThat(army.send()).isZero();
    assertThat(army.send()).isEqualTo(1);
    assertThat(army.canSend()).isFalse();
    assertThatThrownBy(army::send).isInstanceOf(IllegalStateException.class);
    army.lose();
    assertThat(army.send()).isEqualTo(2);
    army.lose();
    assertThat(army.canSend()).isFalse();
    assertThat(army.left()).isEqualTo(1);
  }

  @Test
  void tenFightAtOnceForFiftyAndTwentyForTwoHundred() {
    assertThat(Army.liveCap(50)).isEqualTo(10);
    assertThat(Army.liveCap(200)).isEqualTo(20);
  }

  @Test
  void defendersWinWhenTheAttackersRunOut() {
    var army = new Army(1, 1);
    var war = war(army);
    army.send();
    assertThat(war.ending()).isEmpty();
    army.lose();
    assertThat(war.ending()).contains(War.Ending.ROUTED);
  }

  @Test
  void defendersWinOnTime() {
    var war = war(new Army(1, 1));
    war.advance(Map.of(), 60);
    assertThat(war.ending()).contains(War.Ending.HELD);
  }

  @Test
  void timeDoesNotRunBack() {
    var war = war(new Army(1, 1));
    assertThatThrownBy(() -> war.advance(Map.of(), -5))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(war.secondsLeft()).isEqualTo(60);
  }

  @Test
  void attackersWinByHoldingEnough() {
    var war = war(new Army(1, 1));
    war.advance(Map.of(TILE, new Headcount(1, 0)), 20);
    assertThat(war.ending()).contains(War.Ending.CONQUERED);
    assertThat(War.Ending.CONQUERED.winner()).isEqualTo(Side.ATTACKERS);
  }
}
