package com.shepherdjerred.thestorm.seasonal.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.DoorSchedule;
import com.shepherdjerred.thestorm.seasonal.domain.HuntDisplay;
import com.shepherdjerred.thestorm.seasonal.domain.Metric;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.MonthDay;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;

final class SeasonalYamlTest {

  private static final Path SHIPPED =
      Path.of("../../../server/owned/plugins/TheStorm/seasonal.yml");

  private static final String VALID =
      """
      mainWorld: world
      timeZone: America/Los_Angeles
      events:
        - id: stormnight
          title: Stormnight
          theme: halloween
          currency: lantern_sweets
          firstDay: 10-25
          lastDay: 10-31
          shopGraceDays: 2
          commandAlias: ""
          completionHunt: ""
          completionGoal: ""
          completionContribution: 0
          copy:
            tagline: t
            motd: m
            tab: t
            joinBanner: j
            broadcast: {reminder: r, start: s, lastDay: l}
            discord: {reminder: r, start: s, lastDay: l}
            forum: {title: t, body: b}
          activities:
            - type: doors
              id: knock
              name: Knock
              schedule: {type: daily, visitsPerDay: 1}
              spawnRadius: 64
              doors:
                - {offset: {east: 1, up: 0, south: 0}, material: OAK_DOOR, guide: {label: "Test Door", hint: "Near Spawn"}}
              outcomes:
                - {kind: TREAT, weight: 1, reward: {type: item, material: BREAD, amount: 1}}
            - type: goal
              id: harvest
              name: Harvest
              howTo: Harvest grown crops
              metric: {source: CROPS_HARVESTED}
              minContribution: 1
              tiers:
                - {at: 10, rewards: [{type: crystals, amount: 5}]}
      """;

  @Test
  void parsesTheShippedEvents() {
    var config = SeasonalYaml.load(SHIPPED);

    assertThat(config.mainWorld()).isEqualTo("world");
    assertThat(config.events())
        .extracting(event -> event.id())
        .containsExactly(
            "heartstorm",
            "green_gale",
            "thaw_festival",
            "bloomstorm",
            "solstice",
            "skyfire",
            "deepwater_derby",
            "harvest_moon",
            "hearthfeast",
            "stormnight",
            "winter_vigil",
            "deep_freeze");
    var stormnight = config.event("stormnight").orElseThrow();
    assertThat(stormnight.theme()).isEqualTo("halloween");
    var trickOrTreat = stormnight.activities(Activity.Doors.class).getFirst();
    assertThat(trickOrTreat.doors()).hasSize(11);
    assertThat(trickOrTreat.schedule()).isEqualTo(new DoorSchedule.Daily(11));
    assertThat(stormnight.activities(Activity.Hunt.class).getFirst().items()).hasSize(12);
    assertThat(stormnight.activities(Activity.Hunt.class).getFirst().tiers().get(1).rewards())
        .contains(new Reward.SpellBook("fear"));
    assertThat(stormnight.activities(Activity.Drops.class)).hasSize(1);

    var vigil = config.event("winter_vigil").orElseThrow();
    assertThat(vigil.firstDay()).isEqualTo("12-24");
    assertThat(vigil.lastDay()).isEqualTo("01-01");
    var advent = vigil.activities(Activity.Doors.class).getFirst();
    assertThat(advent.schedule()).isEqualTo(new DoorSchedule.Advent());
    assertThat(advent.doors()).hasSize(9);
    var presents = vigil.activities(Activity.Hunt.class).getFirst();
    assertThat(presents.items()).hasSize(15);
    assertThat(presents.tiers().get(1).rewards()).contains(new Reward.SpellBook("frostbolt"));
    assertThat(presents.display()).isInstanceOf(HuntDisplay.Item.class);
    assertThat(presents.tiers().getLast().rewards())
        .contains(new Reward.Tokens(24), new Reward.Title("vigil_keeper"));
    var light = vigil.activities(Activity.Goal.class).getFirst();
    assertThat(light.target()).isEqualTo(1500);
    assertThat(light.metric()).isInstanceOf(Metric.BlocksPlaced.class);
    assertThat(light.tiers().getLast().rewards()).contains(new Reward.Shards(2));
    assertThat(vigil.activities(Activity.Shop.class))
        .containsExactly(new Activity.Shop("vigil_market", "Winter Vigil Market", "winter-vigil"));
    var freeze = config.event("deep_freeze").orElseThrow();
    assertThat(freeze.activities(Activity.XpBoost.class))
        .containsExactly(new Activity.XpBoost("winter_training", "Winter Training", 1.5, true));
  }

  @Test
  void shippedEventsRunInTheirWindowsAcrossNewYear() {
    var config = SeasonalYaml.load(SHIPPED);

    assertThat(running(config, LocalDate.of(2026, 10, 25))).containsExactly("stormnight");
    assertThat(running(config, LocalDate.of(2026, 10, 24))).isEmpty();
    assertThat(running(config, LocalDate.of(2026, 12, 24))).containsExactly("winter_vigil");
    assertThat(running(config, LocalDate.of(2027, 1, 1))).containsExactly("winter_vigil");
    assertThat(config.runningOn(LocalDate.of(2027, 1, 1)).getFirst().occurrence().year())
        .isEqualTo(2026);
    assertThat(running(config, LocalDate.of(2026, 11, 1))).isEmpty();
    assertThat(running(config, LocalDate.of(2027, 1, 15))).containsExactly("deep_freeze");
    assertThat(running(config, LocalDate.of(2027, 1, 22))).isEmpty();
  }

  @Test
  void everyShippedEventUsesOnlyItsInclusiveAuthoredDays() {
    var config = SeasonalYaml.load(SHIPPED);
    for (var event : config.events()) {
      var start = MonthDay.parse("--" + event.firstDay()).atYear(2026);
      var last = MonthDay.parse("--" + event.lastDay()).atYear(2026);
      var end = last.isBefore(start) ? last.plusYears(1) : last;
      assertThat(running(config, start.minusDays(1))).doesNotContain(event.id());
      assertThat(running(config, end.plusDays(1))).doesNotContain(event.id());
      for (var day : start.datesUntil(end.plusDays(1)).toList()) {
        assertThat(running(config, day)).containsExactly(event.id());
      }
    }
  }

  @Test
  void shippedAdventDoorsAreSpawnDoorsStormnightAlreadyUses() {
    var config = SeasonalYaml.load(SHIPPED);
    var stormnight =
        config.event("stormnight").orElseThrow().activities(Activity.Doors.class).getFirst();
    var advent =
        config.event("winter_vigil").orElseThrow().activities(Activity.Doors.class).getFirst();

    assertThat(stormnight.doors()).containsAll(advent.doors());
  }

  @Test
  void acceptsTheMinimalDocument() {
    assertThat(SeasonalYaml.parse("seasonal.yml", VALID).isOk()).isTrue();
  }

  @Test
  void parsesQuestAndNpcActivitiesAndRejectsBrokenReferences() {
    var content =
        VALID
            + "      - {type: quests, id: gifts, name: Gift delivery, quests: [gift-delivery]}\n"
            + "      - {type: npc, id: guide, name: Vigil Keeper, npc: vigil-keeper}\n";
    assertThat(SeasonalYaml.parse("seasonal.yml", content).isOk()).isTrue();
    assertRejected(content.replace("[gift-delivery]", "[gift-delivery, gift-delivery]"));
    assertRejected(content.replace("npc: vigil-keeper", "npc: Wrong ID"));
  }

  @Test
  void everyShippedGoalSaysHowToHelp() {
    var howTo =
        SeasonalYaml.load(SHIPPED).events().stream()
            .flatMap(event -> event.activities().stream())
            .filter(Activity.Goal.class::isInstance)
            .map(Activity.Goal.class::cast)
            .collect(Collectors.toUnmodifiableMap(Activity.Goal::id, Activity.Goal::howTo));

    assertThat(howTo)
        .hasSize(6)
        .containsEntry("light_the_vigil", "Place lanterns, candles or campfires in Survival");
    assertRejected(VALID.replace("        howTo: Harvest grown crops\n", ""));
    assertRejected(VALID.replace("howTo: Harvest grown crops", "howTo: ' '"));
  }

  @Test
  void rejectsUnknownKeysVariantsAndMissingFields() {
    assertRejected(VALID + "extra: true\n");
    assertRejected(VALID.replace("type: daily", "type: weekly"));
    assertRejected(VALID.replace("source: CROPS_HARVESTED", "source: CAKES_EATEN"));
    assertRejected(VALID.replace("{type: crystals, amount: 5}", "{type: points, amount: 5}"));
    assertRejected(VALID.replace("{type: crystals, amount: 5}", "{amount: 5}"));
    assertRejected(VALID.replace("    theme: halloween\n", ""));
    assertRejected(VALID.replace("forum: {title: t, body: b}", "forum: {title: t}"));
    assertRejected(VALID.replace("minContribution: 1", "minContribution: 1\n        bonus: 2"));
  }

  @Test
  void rejectsInvalidContent() {
    assertRejected(VALID.replace("10-25", "13-25"));
    assertRejected(VALID.replace("10-25", "02-29"));
    assertRejected(VALID.replace("east: 1", "east: 100"));
    assertRejected(VALID.replace("visitsPerDay: 1", "visitsPerDay: 2"));
    assertRejected(VALID.replace("OAK_DOOR", "OAK_TRAPDOOR"));
    assertRejected(VALID.replace("theme: halloween", "theme: Halloween!"));
    assertRejected(VALID.replace("id: harvest", "id: knock"));
    assertRejected(VALID.replace("{at: 10,", "{at: 0,"));
    assertRejected(VALID.replace("tagline: t", "tagline: ' '"));
  }

  @Test
  void adventDoorsMustFitTheEventDays() {
    var advent =
        VALID
            .replace("{type: daily, visitsPerDay: 1}", "{type: advent}")
            .replace("lastDay: 10-31", "lastDay: 10-25");
    assertThat(SeasonalYaml.parse("seasonal.yml", advent).isOk()).isTrue();
    var crowded =
        advent.replace(
            "- {offset: {east: 1, up: 0, south: 0}, material: OAK_DOOR, guide: {label: \"Test Door\", hint: \"Near Spawn\"}}",
            "- {offset: {east: 1, up: 0, south: 0}, material: OAK_DOOR, guide: {label: \"Test Door\", hint: \"Near Spawn\"}}\n"
                + "          - {offset: {east: 2, up: 0, south: 0}, material: OAK_DOOR, guide: {label: \"Door Two\", hint: \"East of Spawn\"}}");
    assertRejected(crowded);
  }

  private static void assertRejected(String yaml) {
    assertThat(yaml).as("the edit must change the document").isNotEqualTo(VALID);
    assertThat(SeasonalYaml.parse("seasonal.yml", yaml).isOk()).as(yaml).isFalse();
  }

  private static java.util.List<String> running(SeasonalConfig config, LocalDate day) {
    return config.runningOn(day).stream().map(running -> running.event().id()).toList();
  }
}
