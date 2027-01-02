package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.war.domain.Muster.Way;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** Where a player who fell comes back. */
final class MusterTest {

  private static final Tile WAITING = new Tile(2, 3);

  private final Conquest field = Plain.field(5);
  private final Way way = new Way(2, Plain.FLAT, Optional.of(WAITING));

  @Test
  void aPlayerComesBackWhereTheirSquadWaits() {
    assertThat(Muster.rejoin(field, Side.DEFENDERS, Map.of(), way)).contains(WAITING);
  }

  @Test
  void aPlayerComesBackElsewhereWhenThereAreEnemiesAbout() {
    var beside = Map.of(new Tile(1, 3), new Headcount(1, 0));
    assertThat(Muster.rejoin(field, Side.DEFENDERS, beside, way))
        .isPresent()
        .isNotEqualTo(Optional.of(WAITING))
        .isEqualTo(Muster.ground(field, Side.DEFENDERS, beside, way));
  }

  @Test
  void aPlayerNeverComesBackOnTheEnemysGround() {
    assertThat(Muster.rejoin(field, Side.ATTACKERS, Map.of(), way)).isEmpty();
  }
}
