package com.shepherdjerred.thestorm.towns.domain.lock;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/** What a player hears about their shared locks on joining a town or camp. */
final class JoinShareNoticeTest {

  @Test
  void nothingIsSaidWhenNoLockIsShared() {
    assertThat(JoinShareNotice.text(0, false)).isEmpty();
    assertThat(JoinShareNotice.text(0, true)).isEmpty();
  }

  @Test
  void aTownJoinCountsTheSharedLocksAndHowToKeepOnePrivate() {
    assertThat(JoinShareNotice.text(3, false))
        .contains(
            "Your town can now open 3 of your locks, but never break them. Look at one and use"
                + " /lock share off to keep it private.");
  }

  @Test
  void aCampJoinNamesTheCampAndOneLockIsSingular() {
    assertThat(JoinShareNotice.text(1, true))
        .contains(
            "Your camp can now open 1 of your locks, but never break it. Look at it and use"
                + " /lock share off to keep it private.");
  }

  @Test
  void aNegativeCountIsABug() {
    assertThatThrownBy(() -> JoinShareNotice.text(-1, false))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
