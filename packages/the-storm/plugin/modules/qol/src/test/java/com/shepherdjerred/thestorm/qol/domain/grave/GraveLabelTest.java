package com.shepherdjerred.thestorm.qol.domain.grave;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class GraveLabelTest {

  static final Instant DIED = Instant.parse("2026-09-25T12:00:00Z");
  static final GravePolicy POLICY = new GravePolicy(Duration.ofHours(2), Duration.ofDays(7));
  static final Grave GRAVE =
      new Grave(
          UUID.fromString("00000000-0000-0000-0000-00000000000a"),
          UUID.fromString("00000000-0000-0000-0000-0000000000a1"),
          "Alice",
          new GravePos("world", 1, 64, 2),
          DIED,
          "minecraft:air");

  static GraveLabel at(Duration sinceDeath) {
    return GraveLabel.of(GRAVE, POLICY, DIED.plus(sinceDeath));
  }

  @Test
  void theTitleNamesTheOwner() {
    assertThat(at(Duration.ZERO).title()).isEqualTo("☠ Alice's grave");
  }

  @Test
  void aFreshGraveIsOwnerOnlyForTheWholeLock() {
    assertThat(at(Duration.ZERO))
        .isEqualTo(
            new GraveLabel(
                "☠ Alice's grave", "Owner only · unlocks in 2h", GraveLabel.State.LOCKED));
  }

  @Test
  void theLockCountsDownInWholeMinutesRoundedUp() {
    assertThat(at(Duration.ofMinutes(20)).status()).isEqualTo("Owner only · unlocks in 1h 40m");
    assertThat(at(Duration.ofMinutes(20).plusSeconds(1)).status())
        .isEqualTo("Owner only · unlocks in 1h 40m");
    assertThat(at(Duration.ofMinutes(119).plusSeconds(59)).status())
        .isEqualTo("Owner only · unlocks in 1m");
  }

  @Test
  void onceUnlockedItIsOpenToEveryoneUntilItExpires() {
    assertThat(at(Duration.ofHours(2)))
        .isEqualTo(
            new GraveLabel(
                "☠ Alice's grave", "Open to everyone · expires in 6d 22h", GraveLabel.State.OPEN));
    assertThat(at(Duration.ofDays(1)).status()).isEqualTo("Open to everyone · expires in 6d");
  }

  @Test
  void anExpiredGraveIsBreakingOpen() {
    assertThat(at(Duration.ofDays(7)))
        .isEqualTo(new GraveLabel("☠ Alice's grave", "Breaking open", GraveLabel.State.EXPIRED));
  }

  @ParameterizedTest
  @CsvSource({
    "PT1S, 1m",
    "PT59S, 1m",
    "PT1M, 1m",
    "PT1M0.000000001S, 2m",
    "PT59M30S, 1h",
    "PT2H, 2h",
    "PT49H59M, 2d 1h",
  })
  void remainingTimeIsCompact(Duration remaining, String text) {
    assertThat(GraveLabel.minutes(remaining)).isEqualTo(text);
  }

  @Test
  void bothLinesMustSaySomething() {
    assertThatThrownBy(() -> new GraveLabel(" ", "Breaking open", GraveLabel.State.EXPIRED))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
