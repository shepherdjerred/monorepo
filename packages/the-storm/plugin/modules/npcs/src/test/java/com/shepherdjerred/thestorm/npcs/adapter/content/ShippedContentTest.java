package com.shepherdjerred.thestorm.npcs.adapter.content;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.npcs.app.dialogue.DialogueGraph.OptionEffect;
import com.shepherdjerred.thestorm.npcs.domain.config.NpcsConfig;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentProblem;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentRules;
import com.shepherdjerred.thestorm.npcs.domain.movement.MovementSettings;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** The shipped {@code npcs.yml} and {@code npcs/*.yml} parse and validate. */
final class ShippedContentTest {

  static final Path OWNED = Path.of("../../../server/owned/plugins/TheStorm");

  static final ContentRules RULES =
      new ContentRules(
          Set.of("minecraft:overworld"),
          Arrays.stream(Track.values()).map(Track::id).collect(Collectors.toUnmodifiableSet()));

  private static Content shipped() {
    return ContentLoader.load(OWNED, RULES)
        .fold(
            content -> content,
            problems -> {
              throw new AssertionError(problems.toString());
            });
  }

  @Test
  void theShippedConfigParses() {
    var config = ConfigFiles.load(OWNED.resolve("npcs.yml"), NpcsConfig.class);
    assertThat(config.movement().speed()).isLessThanOrEqualTo(MovementSettings.MAX_SPEED);
    assertThat(config.navigator().followRange()).isEqualTo(48.0);
    assertThat(config.markers().available()).isEqualTo("!");
    assertThat(config.markers().turnIn()).isEqualTo("?");
    assertThat(config.guard().attackReach()).isLessThan(config.guard().detectionRadius());
    assertThat(config.warningPhrases()).hasSize(24).doesNotHaveDuplicates();
  }

  @Test
  void theShippedContentValidates() {
    var content = shipped();
    assertThat(content.npcs().keySet())
        .contains(
            "stan",
            "darren",
            "zavier",
            "lynn",
            "aldric",
            "braxton",
            "nat",
            "thomas",
            "east-guard",
            "west-guard");
    assertThat(content.chunks()).isNotEmpty();
    assertThat(content.npcs().values().stream().filter(npc -> npc.roles().contains("guard")))
        .hasSize(8);
    for (var id : List.of("east-guard", "west-guard")) {
      var guard = content.npc(id).orElseThrow();
      assertThat(guard.roles()).contains("guard");
      assertThat(content.schedule(guard)).isPresent();
    }
  }

  @Test
  void everyNamedStationHasRoomForPlayersToApproach() {
    var npcs = shipped().sortedNpcs();
    for (var i = 0; i < npcs.size(); i++) {
      var first = npcs.get(i);
      for (var second : npcs.subList(i + 1, npcs.size())) {
        assertThat(first.home().position().distance(second.home().position()))
            .as("spacing between %s and %s", first.id(), second.id())
            .isGreaterThanOrEqualTo(4.0);
      }
    }
  }

  @Test
  void everyTrackHasATrainerWhoseDialogueOpensIt() {
    var content = shipped();
    var trainers =
        content.npcs().values().stream()
            .filter(npc -> npc.trainer().isPresent())
            .collect(
                Collectors.toUnmodifiableMap(
                    npc -> npc.trainer().orElseThrow(), NpcDefinition::id));
    assertThat(trainers)
        .isEqualTo(
            Map.of(
                "shopkeeper", "stan",
                "mechanic", "darren",
                "engineer", "zavier",
                "spellcaster", "lynn",
                "governor", "aldric"));
    for (var id : trainers.values()) {
      var npc = content.npc(id).orElseThrow();
      assertThat(npc.roles()).contains("trainer");
      var dialogue = content.dialogue(npc).orElseThrow();
      assertThat(dialogue.nodes().values())
          .anySatisfy(node ->
              assertThat(node.options())
                  .anyMatch(option -> option.effect() instanceof OptionEffect.OpenTrainer));
    }
  }

  @Test
  void theBankerPointsPlayersToTheAvailableExchange() {
    var content = shipped();
    var braxton = content.npc("braxton").orElseThrow();
    assertThat(braxton.roles()).containsExactly("banker");
    var greet = content.dialogue(braxton).orElseThrow().nodes().get("greet");
    assertThat(java.util.Objects.requireNonNull(greet).text()).contains("/shop braxtons-exchange");
    assertThat(braxton.trainer()).isEmpty();
  }

  @Test
  void theSampleSchedulesAreUsed() {
    var content = shipped();
    assertThat(content.schedule(content.npc("nat").orElseThrow()).orElseThrow().id())
        .isEqualTo("tavern-keeper");
    var smith = content.schedule(content.npc("thomas").orElseThrow()).orElseThrow();
    assertThat(smith.shelter()).contains("smithy-door");
  }

  @Test
  void aMissingFolderIsAProblem(@TempDir Path empty) {
    var problems =
        problems(ContentLoader.load(empty, RULES).fold(content -> List.of(), found -> found));
    assertThat(problems).singleElement().asString().contains("cannot list NPC content");
  }

  @Test
  void strictParsingReportsTheFileAndPath(@TempDir Path data) throws IOException {
    var folder = Files.createDirectories(data.resolve(ContentLoader.DIRECTORY));
    Files.writeString(
        folder.resolve("a.yml"), "places: {}\nskins: {}\nschedules: {}\ndialogues: {}\nnpcs: {}\n");
    Files.writeString(
        folder.resolve("b.yml"), "places: {}\nskins: {}\nschedules: {}\ndialogues: {}\n");
    Files.writeString(folder.resolve("notes.txt"), "not content");
    var problems =
        problems(ContentLoader.load(data, RULES).fold(content -> List.of(), found -> found));
    assertThat(problems)
        .singleElement()
        .satisfies(problem -> {
          assertThat(problem.source()).isEqualTo("npcs/b.yml");
          assertThat(problem.message()).contains("npcs");
        });
  }

  @Test
  void anEmptyFolderMeansNoNpcs(@TempDir Path data) throws IOException {
    Files.createDirectories(data.resolve(ContentLoader.DIRECTORY));
    assertThat(ContentLoader.load(data, RULES).isOk()).isTrue();
  }

  @Test
  void configRecordsRejectBadValues() {
    assertThatThrownBy(() -> new NpcsConfig.Animation(4, 2, 20))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new NpcsConfig.Navigator(8))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new NpcsConfig.Markers("", "?", 2.3))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new NpcsConfig.Dialog("Continue", 0, 30, 8))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new NpcsConfig.Dialog("Continue", 10, 0, 8))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new NpcsConfig.Dialog("Continue", 10, 30, 1))
        .isInstanceOf(IllegalArgumentException.class);
  }

  private static List<ContentProblem> problems(List<ContentProblem> problems) {
    return problems;
  }
}
