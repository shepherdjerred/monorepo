package com.shepherdjerred.thestorm.core.season;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.HashSet;
import java.util.Set;
import org.junit.jupiter.api.Test;

final class ActiveSeasonsTest {

  /** A calendar whose running events the test sets. */
  private static final class FixedCalendar implements ActiveSeasons.Calendar {
    private final Set<String> ids;
    private final Set<String> running = new HashSet<>();

    FixedCalendar(String... ids) {
      this.ids = Set.of(ids);
    }

    FixedCalendar run(String id) {
      running.add(id);
      return this;
    }

    @Override
    public Set<String> eventIds() {
      return ids;
    }

    @Override
    public boolean isActive(String eventId) {
      return running.contains(eventId);
    }
  }

  @Test
  void noSeasonIsActiveWithoutACalendar() {
    var seasons = new ActiveSeasons();
    seasons.reference("shops", Set.of("winter_vigil", "made_up"));

    assertThat(seasons.calendarRegistered()).isFalse();
    assertThat(seasons.isActive("winter_vigil")).isFalse();
    assertThat(seasons.isActive("made_up")).isFalse();
    assertThat(seasons.unknown(Set.of("made_up"))).isEmpty();
  }

  @Test
  void aRegisteredCalendarAnswersForItsEvents() {
    var seasons = new ActiveSeasons();
    seasons.register(new FixedCalendar("winter_vigil", "heartstorm").run("winter_vigil"));

    assertThat(seasons.isActive("winter_vigil")).isTrue();
    assertThat(seasons.isActive("heartstorm")).isFalse();
  }

  @Test
  void askingAboutAnUnknownEventThrowsOnceACalendarIsRegistered() {
    var seasons = new ActiveSeasons();
    seasons.register(new FixedCalendar("winter_vigil"));

    assertThatThrownBy(() -> seasons.isActive("winter_vigl"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("winter_vigl");
  }

  @Test
  void registrationFailsWhenEarlierContentNamedAnUnknownEvent() {
    var seasons = new ActiveSeasons();
    seasons.reference("shops", Set.of("winter_vigil"));
    seasons.reference("npcs", Set.of("winter_vigl"));

    assertThatThrownBy(() -> seasons.register(new FixedCalendar("winter_vigil")))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("npcs")
        .hasMessageContaining("winter_vigl");
    assertThat(seasons.calendarRegistered()).isFalse();
  }

  @Test
  void laterReferencesAreCheckedAsTheyArrive() {
    var seasons = new ActiveSeasons();
    seasons.register(new FixedCalendar("winter_vigil"));

    seasons.reference("quests", Set.of("winter_vigil"));
    assertThatThrownBy(() -> seasons.reference("quests", Set.of("deep_freeze")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("deep_freeze");
    assertThat(seasons.unknown(Set.of("winter_vigil", "deep_freeze")))
        .containsExactly("deep_freeze");
  }

  @Test
  void aReloadReplacesTheOwnersEarlierReferences() {
    var seasons = new ActiveSeasons();
    seasons.reference("npcs", Set.of("gone"));
    seasons.reference("npcs", Set.of("winter_vigil"));

    seasons.register(new FixedCalendar("winter_vigil"));

    assertThat(seasons.calendarRegistered()).isTrue();
  }

  @Test
  void malformedIdsAndASecondCalendarAreRejected() {
    var seasons = new ActiveSeasons();
    assertThatThrownBy(() -> seasons.reference("shops", Set.of("Winter Vigil")))
        .isInstanceOf(IllegalArgumentException.class);

    var calendar = new FixedCalendar("winter_vigil");
    seasons.register(calendar);
    assertThatThrownBy(() -> seasons.register(new FixedCalendar("winter_vigil")))
        .isInstanceOf(IllegalStateException.class);

    seasons.unregister(calendar);
    assertThat(seasons.calendarRegistered()).isFalse();
    assertThat(seasons.isActive("anything")).isFalse();
  }
}
