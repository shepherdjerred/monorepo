package com.shepherdjerred.thestorm.returning.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class WelcomeBackTest {

  private static final LegacyProfile MIKSUU =
      new LegacyProfile(
          UUID.fromString("00d48bd1-aee1-4a79-9ddb-b6f098613806"),
          "Miksuu",
          "main-map1-2015-07-09",
          Optional.of("Miksuu"));

  @Test
  void anArchivedPlayerIsGreetedByTheirArchivedNameAndFirstYear() {
    var plan = WelcomeBack.plan("Miksuu", Optional.of(MIKSUU), true, homes());

    assertThat(plan.greeting())
        .isEqualTo(new WelcomeBack.Greeting("Miksuu", "Miksuu", OptionalInt.of(2015)));
    assertThat(plan.greeting().renamed()).isFalse();
    assertThat(plan.ogTitle()).isTrue();
    assertThat(plan.forumName()).contains("Miksuu");
  }

  @Test
  void aRenamedPlayerKeepsTheArchivedNameAndTheirNewOne() {
    var plan = WelcomeBack.plan("NewMiks", Optional.of(MIKSUU), false, homes());

    assertThat(plan.greeting().renamed()).isTrue();
    assertThat(plan.greeting().archivedName()).isEqualTo("Miksuu");
    assertThat(plan.greeting().currentName()).isEqualTo("NewMiks");
    // Only case differs: the same name.
    assertThat(WelcomeBack.plan("miksuu", Optional.of(MIKSUU), false, homes()).greeting().renamed())
        .isFalse();
  }

  @Test
  void aStaffGrantHasNoArchiveYearOrForumName() {
    var plan = WelcomeBack.plan("Granted", Optional.empty(), true, homes());

    assertThat(plan.greeting())
        .isEqualTo(new WelcomeBack.Greeting("Granted", "Granted", OptionalInt.empty()));
    assertThat(plan.forumName()).isEmpty();
  }

  @Test
  void theTownLinePrefersAnOwnedTownThenReclaimableTownsThenHomes() {
    assertThat(plan(List.of("Oakvale"), List.of("Riverton")).town())
        .isEqualTo(new WelcomeBack.Town.Owned("Oakvale"));
    assertThat(plan(List.of(), List.of("Riverton", "Old Port")).town())
        .isEqualTo(new WelcomeBack.Town.Reclaimable(List.of("Riverton", "Old Port")));
    assertThat(plan(List.of(), List.of()).town()).isEqualTo(new WelcomeBack.Town.Homes());
  }

  @Test
  void archiveYearsComeFromTheArchiveId() {
    assertThat(WelcomeBack.firstYear("main-map1-2015-07-09")).isEqualTo(2015);
    assertThat(WelcomeBack.firstYear("creative-2016-01-10")).isEqualTo(2016);
    assertThat(WelcomeBack.firstYear("asterism-2016-02")).isEqualTo(2016);
    assertThat(WelcomeBack.firstYear("kargeth-2012-09-11")).isEqualTo(2012);
    assertThatThrownBy(() -> WelcomeBack.firstYear("main-map1"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void aLetterDropsSectionsFromTheEndToFitButKeepsTheGreeting() {
    var sections = List.of("Hello there.", "Second part.", "Third part.");

    assertThat(WelcomeBack.letter(sections, 2000))
        .isEqualTo("Hello there.\n\nSecond part.\n\nThird part.");
    assertThat(WelcomeBack.letter(sections, 30)).isEqualTo("Hello there.\n\nSecond part.");
    assertThat(WelcomeBack.letter(sections, 12)).isEqualTo("Hello there.");
    assertThatThrownBy(() -> WelcomeBack.letter(sections, 5))
        .isInstanceOf(IllegalArgumentException.class);
  }

  private static WelcomeBack plan(List<String> owned, List<String> reclaimable) {
    return WelcomeBack.plan(
        "Miksuu", Optional.of(MIKSUU), true, WelcomeBack.Town.of(owned, reclaimable));
  }

  private static WelcomeBack.Town homes() {
    return WelcomeBack.Town.of(List.of(), List.of());
  }
}
