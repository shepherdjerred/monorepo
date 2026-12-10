package com.shepherdjerred.thestorm.messages.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.messages.domain.AnnouncementCadence.Moment;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;

final class AnnouncementCadenceTest {

  private static final Instant T0 = Instant.parse("2026-12-09T12:00:00Z");
  private static final Moment LOBBY = new Moment("rwf", "LOBBY_OPENED");

  private final AnnouncementCadence fresh = AnnouncementCadence.of(Duration.ofSeconds(60));

  @Test
  void theFirstAnnouncementOfAPairGoesOut() {
    assertThat(fresh.admit(LOBBY, T0)).isPresent();
  }

  @Test
  void aRepeatInsideTheGapIsDroppedAndOneAtTheGapGoesOut() {
    var after = fresh.admit(LOBBY, T0).orElseThrow();

    assertThat(after.admit(LOBBY, T0.plusSeconds(59))).isEmpty();
    assertThat(after.admit(LOBBY, T0.plusSeconds(60))).isPresent();
  }

  @Test
  void aDroppedRepeatDoesNotRestartTheGap() {
    var after = fresh.admit(LOBBY, T0).orElseThrow();
    assertThat(after.admit(LOBBY, T0.plusSeconds(30))).isEmpty();

    assertThat(after.admit(LOBBY, T0.plusSeconds(60))).isPresent();
  }

  @Test
  void eachGameAndKindHasItsOwnGap() {
    var after = fresh.admit(LOBBY, T0).orElseThrow();

    assertThat(after.admit(new Moment("rwf", "FINISHED"), T0)).isPresent();
    assertThat(after.admit(new Moment("arena:colosseum", "LOBBY_OPENED"), T0)).isPresent();
  }

  @Test
  void admittingNeverChangesTheOriginal() {
    var _ = fresh.admit(LOBBY, T0).orElseThrow();

    assertThat(fresh.last()).isEmpty();
    assertThat(fresh.admit(LOBBY, T0)).isPresent();
  }

  @Test
  void rejectsANonPositiveGapAndBlankKeys() {
    assertThatThrownBy(() -> AnnouncementCadence.of(Duration.ZERO))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Moment(" ", "STARTED"))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
