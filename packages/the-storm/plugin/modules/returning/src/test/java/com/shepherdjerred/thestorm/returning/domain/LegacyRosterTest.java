package com.shepherdjerred.thestorm.returning.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class LegacyRosterTest {

  private static final UUID RIOT = UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0");
  private static final UUID PIG = UUID.fromString("c538a540-3e91-4680-9e98-43f4d811e8e2");

  private static String csv(String... rows) {
    return "# provenance\n# more provenance\n"
        + LegacyRoster.COLUMNS
        + "\n"
        + String.join("\n", rows)
        + "\n";
  }

  @Test
  void parsesRowsWithAndWithoutForumNames() {
    var roster =
        LegacyRoster.parse(
            csv(
                RIOT + ",RiotShielder,main-map1-2015-07-09,RiotShielder",
                PIG + ",Pigrider102,main-map2-2016-01-10,"));

    assertThat(roster.size()).isEqualTo(2);
    assertThat(roster.profile(RIOT))
        .contains(
            new LegacyProfile(
                RIOT, "RiotShielder", "main-map1-2015-07-09", Optional.of("RiotShielder")));
    assertThat(roster.profile(PIG).orElseThrow().forumName()).isEmpty();
    assertThat(roster.contains(UUID.randomUUID())).isFalse();
    assertThat(roster.named("riotshielder")).extracting(LegacyProfile::uuid).containsExactly(RIOT);
    assertThat(roster.named("nobody")).isEmpty();
  }

  @Test
  void rejectsAMissingOrWrongHeader() {
    assertThatThrownBy(() -> LegacyRoster.parse("# only comments\n"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("column header");
    assertThatThrownBy(() -> LegacyRoster.parse("uuid,name\n" + RIOT + ",RiotShielder"))
        .hasMessageContaining("line 1");
  }

  @Test
  void rejectsMalformedRows() {
    assertThatThrownBy(() -> LegacyRoster.parse(csv(RIOT + ",RiotShielder,main-map1")))
        .hasMessage("legacy roster line 4: expected 4 fields");
    assertThatThrownBy(() -> LegacyRoster.parse(csv("not-a-uuid,RiotShielder,main-map1,")))
        .hasMessageContaining("invalid UUID");
    assertThatThrownBy(() ->
            LegacyRoster.parse(
                csv(RIOT.toString().toUpperCase(Locale.ROOT) + ",RiotShielder,main-map1,")))
        .hasMessageContaining("canonical lowercase");
    assertThatThrownBy(() -> LegacyRoster.parse(csv(RIOT + ",Riot Shielder,main-map1,")))
        .hasMessageContaining("invalid account name");
    assertThatThrownBy(() -> LegacyRoster.parse(csv(RIOT + ",RiotShielder,Main Map,")))
        .hasMessageContaining("invalid archive id");
    assertThatThrownBy(() -> LegacyRoster.parse(csv(RIOT + ",RiotShielder,main-map1, Riot")))
        .hasMessageContaining("whitespace");
    assertThatThrownBy(() -> LegacyRoster.parse(csv(RIOT + ",RiotShielder,main-map1,", "")))
        .hasMessageContaining("line 5");
  }

  @Test
  void rejectsDuplicatePlayers() {
    assertThatThrownBy(() ->
            LegacyRoster.parse(
                csv(RIOT + ",RiotShielder,main-map1,", RIOT + ",XiguaJerred,main-map2,")))
        .hasMessage("legacy roster line 5: duplicate player %s", RIOT);
  }

  @Test
  void rejectsAnEmptyRoster() {
    assertThatThrownBy(() -> LegacyRoster.parse(csv())).hasMessageContaining("line 4");
    assertThatThrownBy(() -> LegacyRoster.parse(LegacyRoster.COLUMNS + "\n"))
        .hasMessage("legacy roster has no players");
  }
}
