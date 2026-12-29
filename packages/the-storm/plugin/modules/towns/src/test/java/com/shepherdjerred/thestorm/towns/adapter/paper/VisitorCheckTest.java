package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.townA;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class VisitorCheckTest {
  private final TownsState state = new TownsState(new RegionIndex(List.of()));

  @Test
  void publicMarketSeparatesTradingAndRidingFromTakingOrHarming() {
    var market = claim(TOWN_A, 0, 0, ClaimFlag.PUBLIC_ENTITIES, ClaimFlag.PUBLIC_SWITCHES);
    var visitor = new VisitorCheck(state, market, Optional.empty());
    assertThat(visitor.entity(Subject.VILLAGER, false)).isEqualTo("Trade yes · Move no · Hurt no");
    assertThat(visitor.entity(Subject.VEHICLE, true))
        .contains("Ride yes", "Break no", "Take items no");
    assertThat(visitor.entity(Subject.ITEM_FRAME, false)).isEqualTo("Handle display no · Break no");
    assertThat(visitor.entity(Subject.ANIMAL, false)).isEqualTo("Care no · Move no · Hurt no");
    assertThat(visitor.summary()).contains("Use doors yes (public)", "Break no (no permission)");
    assertThat(visitor.pickup()).isTrue();
  }

  @Test
  void personalLandSuppressesPublicFlagsAndOnlyTheNamedHelperGetsAccess() {
    state.addTown(townA());
    var house =
        claim(
                TOWN_A,
                0,
                0,
                ClaimFlag.PUBLIC_ENTITIES,
                ClaimFlag.PUBLIC_BUILD,
                ClaimFlag.PRIVATE_PICKUP)
            .withResident(Optional.of(MEMBER))
            .withTrust(NOMAD, true);
    var check = new VisitorCheck(state, house, Optional.empty());
    assertThat(check.pickup()).isFalse();
    assertThat(check.summary()).contains("Break no (personal home)");
    assertThat(check.entity(Subject.VILLAGER, false)).startsWith("Trade no");
    var invited = new VisitorCheck(state, house, Optional.of(new PlayerRef(NOMAD, "Moss")));
    assertThat(invited.summary()).contains("Break yes (invitation here)");
    assertThat(invited.pickup()).isTrue();
    assertThat(invited.entity(Subject.VILLAGER, false)).startsWith("Trade no");
  }
}
