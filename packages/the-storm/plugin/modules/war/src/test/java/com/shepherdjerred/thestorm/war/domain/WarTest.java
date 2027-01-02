package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class WarTest {

  private static final Tile TILE = new Tile(0, 0);

  private static War war(Army attackers) {
    return war(attackers, new Army(1, 1));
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

  private static War war(Army attackers, Army defenders) {
    return new War(new Conquest(List.of(TILE), List.of(TILE), 20, 0.5), attackers, defenders, 60);
  }

  @Test
  void attackersWinWhenTheDefendersRunOut() {
    var defenders = new Army(2, 1);
    var war = war(new Army(1, 1), defenders);
    defenders.send();
    defenders.lose();
    assertThat(war.ending()).as("one still waits to be sent").isEmpty();
    defenders.send();
    assertThat(war.ending()).as("one still fights").isEmpty();
    defenders.lose();
    // A player holding the chunk does not keep the war going.
    war.advance(Map.of(TILE, new Headcount(0, 1)), 0.25);
    assertThat(war.ending()).contains(War.Ending.OVERRUN);
    assertThat(War.Ending.OVERRUN.winner()).isEqualTo(Side.ATTACKERS);
  }

  @Test
  void theTownStandsWhenBothSidesRunOutAtOnce() {
    var attackers = new Army(1, 1);
    var defenders = new Army(1, 1);
    for (var army : List.of(attackers, defenders)) {
      army.send();
      army.lose();
    }
    assertThat(war(attackers, defenders).ending()).contains(War.Ending.ROUTED);
  }

  @Test
  void aDrillAgainstNobodyIsWonByTakingTheGround() {
    var nobody = new Army(0, 1);
    assertThat(nobody.canSend()).isFalse();
    var war = war(new Army(1, 1), nobody);
    war.advance(Map.of(TILE, new Headcount(1, 0)), 19);
    assertThat(war.ending()).isEmpty();
    war.advance(Map.of(TILE, new Headcount(1, 0)), 1);
    assertThat(war.ending()).contains(War.Ending.CONQUERED);
    assertThat(war.seconds()).isEqualTo(20);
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
