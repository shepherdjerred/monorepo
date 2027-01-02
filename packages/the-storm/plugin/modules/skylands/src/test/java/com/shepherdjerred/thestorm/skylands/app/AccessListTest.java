package com.shepherdjerred.thestorm.skylands.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsAccess;
import java.util.List;
import org.junit.jupiter.api.Test;

final class AccessListTest {
  private final AccessList list = new AccessList();

  @Test
  void refusesEveryoneButSettlesNothingBeforeTheFirstRead() {
    assertThat(list.refusal("Tester"))
        .hasValueSatisfying(refusal -> assertThat(refusal.settled()).isFalse());
  }

  @Test
  void admitsListedPlayersInAnyLetterCase() {
    list.update(new SkylandsAccess(false, List.of("Tester")));
    assertThat(list.refusal("tester")).isEmpty();
    assertThat(list.refusal("Stranger")).map(WorldEntry.Refusal::settled).contains(true);
  }

  @Test
  void refusesAPlayerTakenOffTheList() {
    list.update(new SkylandsAccess(false, List.of("Tester")));
    list.update(new SkylandsAccess(false, List.of()));
    assertThat(list.refusal("Tester")).isPresent();
  }

  @Test
  void admitsEveryoneOnceOpen() {
    list.update(new SkylandsAccess(true, List.of()));
    assertThat(list.refusal("Stranger")).isEmpty();
  }

  @Test
  void isOpenOnlyAfterLaunchAndNotJustForListedPlayers() {
    assertThat(list.open()).isFalse();
    list.update(new SkylandsAccess(false, List.of("Tester")));
    assertThat(list.open()).isFalse();
    list.update(new SkylandsAccess(true, List.of()));
    assertThat(list.open()).isTrue();
  }

  @Test
  void rejectsABlankName() {
    assertThatThrownBy(() -> new SkylandsAccess(false, List.of(" ")))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
