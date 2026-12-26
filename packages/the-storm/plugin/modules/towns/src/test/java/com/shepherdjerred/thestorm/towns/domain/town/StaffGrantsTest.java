package com.shepherdjerred.thestorm.towns.domain.town;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.FOUNDED;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimAllowance;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimLimits;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;

final class StaffGrantsTest {
  private static final CampPolicy POLICY =
      new CampPolicy(16, 8, List.of(new CampPolicy.Protection(0, 7)), 2, 24, 5);
  private static final ClaimLimits LIMITS =
      ClaimLimits.holding(new ClaimAllowance(16, List.of(8, 16, 24, 32, 40)), 16);

  @Test
  void aBonusRaisesACampsLimitAndSurvivesTheCharter() {
    var camp = Town.camp(TOWN_A, "Camp", FOUNDED, OWNER).withBonusChunks(5);

    assertThat(LIMITS.maxClaims(camp)).isEqualTo(21);
    var town = camp.keptUntil(FOUNDED.plus(Duration.ofDays(30))).chartered("Aegis", 1);
    assertThat(LIMITS.maxClaims(town)).isEqualTo(29);
    assertThat(town.grants().keptUntil()).isEmpty();
    assertThat(LIMITS.maxClaims(town.withBonusChunks(0))).isEqualTo(24);
  }

  @Test
  void anExtendedCampIsKeptUntilThenAndWarnsAgain() {
    var until = FOUNDED.plus(Duration.ofDays(20));
    var camp = Town.camp(TOWN_A, "Camp", FOUNDED, OWNER).warned().keptUntil(until);

    assertThat(CampClock.lapsesAt(camp, POLICY)).isEqualTo(until);
    assertThat(CampClock.decide(camp, FOUNDED.plus(Duration.ofDays(8)), false, POLICY))
        .isEqualTo(CampClock.Action.NONE);
    assertThat(CampClock.decide(camp, until.minus(Duration.ofDays(1)), false, POLICY))
        .isEqualTo(CampClock.Action.WARN);
    assertThat(CampClock.decide(camp, until, false, POLICY)).isEqualTo(CampClock.Action.LAPSE);
  }

  @Test
  void aLaterVisitCanStillOutlastTheExtension() {
    var camp =
        Town.camp(TOWN_A, "Camp", FOUNDED, OWNER)
            .keptUntil(FOUNDED.plus(Duration.ofDays(10)))
            .seen(FOUNDED.plus(Duration.ofDays(9)));

    assertThat(CampClock.lapsesAt(camp, POLICY)).isEqualTo(FOUNDED.plus(Duration.ofDays(16)));
  }

  @Test
  void aTownCannotBeKeptAndABonusIsNeverNegative() {
    var town = Town.found(TOWN_A, "Aegis", FOUNDED, OWNER);

    assertThatThrownBy(() -> town.keptUntil(FOUNDED)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> town.withBonusChunks(-1)).isInstanceOf(IllegalArgumentException.class);
  }
}
