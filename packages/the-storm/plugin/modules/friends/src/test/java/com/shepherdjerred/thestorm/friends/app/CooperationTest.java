package com.shepherdjerred.thestorm.friends.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.friends.app.Cooperation.Signal;
import com.shepherdjerred.thestorm.friends.domain.FriendSettings;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class CooperationTest {
  private final UUID zara = UUID.randomUUID();
  private final UUID frog = UUID.randomUUID();
  private final Cooperation.Pair pair = new Cooperation.Pair(zara, frog);
  private final Instant now = Instant.parse("2026-12-28T08:00:00Z");

  @Test
  void aTeleportRequiresASecondActionInTheSameFirstSession() {
    var actions = new Cooperation();
    assertThat(actions.record(pair, now, Signal.TELEPORT, true)).isFalse();
    assertThat(actions.record(pair, now, Signal.SHARE, true)).isTrue();
    assertThat(actions.record(pair, now, Signal.SHARE, true)).isFalse();
    assertThat(actions.record(pair, now, Signal.TELEPORT, true)).isFalse();
    actions.leave(zara);
    assertThat(actions.record(pair, now, Signal.SHARE, false)).isFalse();
  }

  @Test
  void repeatedClicksExpireAndOnlySeparateDaysCount() {
    var actions = new Cooperation();
    assertThat(actions.record(pair, now, Signal.SHARE, false)).isFalse();
    assertThat(actions.record(pair, now, Signal.SHARE, false)).isFalse();
    assertThat(actions.record(pair, now.plus(Duration.ofDays(8)), Signal.SHARE, false)).isFalse();
    assertThat(actions.record(pair, now.plus(Duration.ofDays(9)), Signal.SHARE, false)).isTrue();
  }

  @Test
  void cooldownsAndSuppressionApplyToTheRightPeople() {
    var book = new FriendBook();
    var third = UUID.randomUUID();
    book.remember(new Suggestion(zara, frog, now, false));
    assertThat(Cooperation.eligible(book, zara, third, now)).isFalse();
    assertThat(Cooperation.eligible(book, zara, third, now.plus(Duration.ofDays(1)))).isTrue();
    assertThat(Cooperation.eligible(book, frog, zara, now.plus(Duration.ofDays(1)))).isFalse();
    var later = now.plus(Duration.ofDays(31));
    assertThat(Cooperation.eligible(book, frog, zara, later)).isTrue();
    book.remember(Suggestion.declined(frog, zara));
    assertThat(Cooperation.eligible(book, zara, frog, later)).isFalse();
    book.putSettings(zara, FriendSettings.DEFAULT.withSuggestions(false));
    assertThat(Cooperation.eligible(book, zara, third, later)).isFalse();
  }
}
