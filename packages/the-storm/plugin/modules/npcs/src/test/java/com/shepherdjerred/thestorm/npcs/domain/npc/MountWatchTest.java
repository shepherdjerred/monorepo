package com.shepherdjerred.thestorm.npcs.domain.npc;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

final class MountWatchTest {

  @Test
  void aRiderWhoseMountFellRemountsAtTheNextDawn() {
    var watch = new MountWatch();
    assertThat(watch.shouldRemount("east-outrider", false, 4)).isFalse();
    assertThat(watch.shouldRemount("east-outrider", false, 4)).isFalse();
    assertThat(watch.shouldRemount("east-outrider", false, 5)).isTrue();
  }

  @Test
  void aMountedRiderIsNeverRemounted() {
    var watch = new MountWatch();
    assertThat(watch.shouldRemount("finn", true, 1)).isFalse();
    assertThat(watch.shouldRemount("finn", true, 2)).isFalse();
  }

  @Test
  void aLossRecordedBeforeDawnCanRemountOnTheFirstCheckAfterDawn() {
    var watch = new MountWatch();
    watch.shouldRemount("east-outrider", true, 4);
    watch.dismounted("east-outrider", 4);
    watch.dismounted("east-outrider", 5);

    assertThat(watch.shouldRemount("east-outrider", false, 5)).isTrue();
  }

  @Test
  void ridingAgainClearsTheFall() {
    var watch = new MountWatch();
    watch.shouldRemount("east-outrider", false, 4);
    watch.shouldRemount("east-outrider", true, 4);
    assertThat(watch.shouldRemount("east-outrider", false, 5)).isFalse();
    assertThat(watch.shouldRemount("east-outrider", false, 6)).isTrue();
  }

  @Test
  void forgettingARiderStartsItsDayOver() {
    var watch = new MountWatch();
    watch.shouldRemount("east-outrider", false, 4);
    watch.forget("east-outrider");
    assertThat(watch.shouldRemount("east-outrider", false, 5)).isFalse();
  }

  @Test
  void remountingOnceStartsAFreshWatch() {
    var watch = new MountWatch();
    watch.shouldRemount("east-outrider", false, 4);
    assertThat(watch.shouldRemount("east-outrider", false, 5)).isTrue();
    assertThat(watch.shouldRemount("east-outrider", false, 5)).isFalse();
  }
}
