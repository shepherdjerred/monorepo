package com.shepherdjerred.thestorm.spells.domain.ally;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class AllegianceTest {

  private static final UUID CASTER = UUID.fromString("00000000-0000-4000-8000-000000000001");
  private static final UUID NEIGHBOUR = UUID.fromString("00000000-0000-4000-8000-000000000002");
  private static final UUID STRANGER = UUID.fromString("00000000-0000-4000-8000-000000000003");
  private static final UUID WOLF = UUID.fromString("00000000-0000-4000-8000-00000000000a");
  private static final UUID TOWN = UUID.fromString("00000000-0000-4000-8000-0000000000aa");
  private static final UUID RIVAL = UUID.fromString("00000000-0000-4000-8000-0000000000bb");

  private static boolean ally(Optional<UUID> casterTown, Allegiance.Candidate candidate) {
    return Allegiance.isAlly(CASTER, casterTown, candidate);
  }

  @Test
  void theCasterIsAlwaysTheirOwnAlly() {
    assertThat(ally(Optional.empty(), Allegiance.Candidate.player(CASTER, Optional.empty())))
        .isTrue();
  }

  @Test
  void townMatesAreAlliesButOtherTownsAndStrangersAreNot() {
    assertThat(ally(Optional.of(TOWN), Allegiance.Candidate.player(NEIGHBOUR, Optional.of(TOWN))))
        .isTrue();
    assertThat(ally(Optional.of(TOWN), Allegiance.Candidate.player(STRANGER, Optional.of(RIVAL))))
        .isFalse();
    assertThat(ally(Optional.of(TOWN), Allegiance.Candidate.player(STRANGER, Optional.empty())))
        .isFalse();
  }

  @Test
  void twoTownlessPlayersAreNotAllies() {
    assertThat(ally(Optional.empty(), Allegiance.Candidate.player(STRANGER, Optional.empty())))
        .isFalse();
  }

  @Test
  void onlyTheCastersOwnPetsAreAllies() {
    assertThat(ally(Optional.empty(), Allegiance.Candidate.creature(WOLF, Optional.of(CASTER))))
        .isTrue();
    assertThat(ally(Optional.of(TOWN), Allegiance.Candidate.creature(WOLF, Optional.of(NEIGHBOUR))))
        .isFalse();
    assertThat(ally(Optional.of(TOWN), Allegiance.Candidate.creature(WOLF, Optional.empty())))
        .isFalse();
  }
}
