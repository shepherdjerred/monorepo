package com.shepherdjerred.thestorm.towns.domain.claiming;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.chunk;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.util.List;
import org.junit.jupiter.api.Test;

final class ClaimRemovalTest {
  private final TownsState state = new TownsState(new RegionIndex(List.of()));

  @Test
  void squareThatSeparatesAComponentRequiresAnOverride() {
    var town = Fixtures.townA();
    state.addTown(town);
    state.addClaim(claim(TOWN_A, -2, 0));
    var selected = square();
    state.addClaim(claim(TOWN_A, 2, 0));

    assertThat(preview(town, false))
        .isEqualTo(Result.err(List.of(new ClaimProblem.WouldDisconnect())));
    assertThat(preview(town, true)).isEqualTo(Result.ok(selected));
  }

  @Test
  void remainingChunksConnectedAroundTheSquareMayBeKept() {
    var town = Fixtures.townA();
    state.addTown(town);
    state.addClaim(claim(TOWN_A, -2, 0));
    var selected = square();
    state.addClaim(claim(TOWN_A, 2, 0));
    state.addClaim(claim(TOWN_A, 75, 75));
    state.addClaim(claim(TOWN_A, -2, -1));
    state.addClaim(claim(TOWN_A, 2, -1));
    for (int x = -2; x <= 2; x++) {
      state.addClaim(claim(TOWN_A, x, -2));
    }

    assertThat(preview(town, false)).isEqualTo(Result.ok(selected));
  }

  @Test
  void aCenterMayOnlyBeReleasedWithTheRestOfItsHolding() {
    var town = Fixtures.townA();
    state.addTown(town);
    var selected = square();

    assertThat(preview(town, false)).isEqualTo(Result.ok(selected));

    state.addClaim(claim(TOWN_A, 2, 0));

    assertThat(preview(town, true)).isEqualTo(Result.err(List.of(new ClaimProblem.FixedCenter())));
  }

  @Test
  void aCampSquareCannotReleaseAnotherHoldingOrWildernessEvenWithOverride() {
    var camp = Town.camp(TOWN_A, "Aegis", Fixtures.FOUNDED, OWNER);
    state.addTown(camp);
    state.addTown(Fixtures.townB());
    var selected = square();

    assertThat(preview(camp, false)).isEqualTo(Result.ok(selected));

    var corner = selected.getLast().chunk();
    state.removeClaim(corner);

    assertThat(preview(camp, true)).isEqualTo(Result.err(List.of(new ClaimProblem.NotClaimed())));

    state.addClaim(claim(TOWN_B, corner.x(), corner.z()));

    assertThat(preview(camp, true))
        .isEqualTo(Result.err(List.of(new ClaimProblem.OwnedByOtherTown(TOWN_B))));
  }

  private List<Claim> square() {
    var chunks = chunk(0, 0).square(1);
    var selected = chunks.stream().map(c -> claim(TOWN_A, c.x(), c.z())).toList();
    selected.forEach(state::addClaim);
    return selected;
  }

  private Result<List<Claim>, List<ClaimProblem>> preview(Town town, boolean override) {
    return ClaimRemoval.preview(new ClaimAttempt(OWNER, town, chunk(0, 0), state), 1, override);
  }
}
