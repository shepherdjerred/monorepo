package com.shepherdjerred.thestorm.npcs.adapter.content;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.npcs.app.dialogue.DialogueGraph.OptionEffect;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceCompiler;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceFile;
import com.shepherdjerred.thestorm.npcs.domain.config.NpcsConfig;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentProblem;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentRules;
import com.shepherdjerred.thestorm.npcs.domain.geo.Spot;
import com.shepherdjerred.thestorm.npcs.domain.movement.MovementSettings;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import com.shepherdjerred.thestorm.npcs.domain.npc.Skin;
import com.shepherdjerred.thestorm.npcs.domain.schedule.Activity;
import com.shepherdjerred.thestorm.npcs.domain.schedule.TimeOfDay;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import org.bukkit.configuration.file.YamlConfiguration;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** The shipped {@code npcs.yml} and {@code npcs/*.yml} parse and validate. */
final class ShippedContentTest {

  static final Path OWNED = Path.of("../../../server/owned/plugins/TheStorm");

  /** How far from Anna's greeting spot counts as the Welcome Plaza, which keeps one greeter. */
  private static final double WELCOME_PLAZA_RADIUS = 25.0;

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
    assertThat(config.movement().guardPatrolDwellMinTicks()).isEqualTo(20);
    assertThat(config.movement().guardPatrolDwellMaxTicks()).isEqualTo(60);
    assertThat(config.navigator().followRange()).isEqualTo(48.0);
    assertThat(config.markers().available()).isEqualTo("!");
    assertThat(config.markers().turnIn()).isEqualTo("?");
    assertThat(config.guard().attackReach()).isLessThan(config.guard().detectionRadius());
    assertThat(config.warningPhrases()).hasSize(24).doesNotHaveDuplicates();
  }

  @Test
  void eachPatrollingGuardHasDistinctDayAndNightBeats() {
    var content = shipped();
    var guards =
        content.sortedNpcs().stream().filter(npc -> npc.roles().contains("guard")).toList();
    for (var guard : guards) {
      if (guard.id().equals("guard-captain")) {
        assertThat(content.schedule(guard)).isEmpty();
        continue;
      }
      var schedule = content.schedule(guard).orElseThrow();
      var day = schedule.activityAt(TimeOfDay.of(12, 0));
      var night = schedule.activityAt(TimeOfDay.of(23, 0));
      assertThat(day).as("%s day beat", guard.id()).isInstanceOf(Activity.Patrol.class);
      assertThat(night).as("%s night beat", guard.id()).isInstanceOf(Activity.Patrol.class);
      assertThat(night).as("%s route changes at night", guard.id()).isNotEqualTo(day);
    }
  }

  @Test
  void theShippedContentValidates() {
    var content = shipped();
    assertThat(content.npcs().keySet())
        .contains(
            "stan",
            "darren",
            "lynn",
            "aldric",
            "braxton",
            "nat",
            "thomas",
            "east-guard",
            "west-guard");
    assertThat(content.chunks()).isNotEmpty();
    assertThat(content.npcs().values().stream().filter(npc -> npc.roles().contains("guard")))
        .hasSize(14);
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
            .isGreaterThanOrEqualTo(5.0);
      }
    }
  }

  @Test
  void citizensNameHologramsFaceTheCamera() throws IOException {
    var citizensConfig = Files.readString(OWNED.resolve("../Citizens/config.yml"));
    assertThat(citizensConfig)
        .contains("default-renderer: display")
        .contains("default-renderer-settings:")
        .contains("billboard: CENTER");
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
  void theBankerOpensBothExchanges() {
    var content = shipped();
    var braxton = content.npc("braxton").orElseThrow();
    assertThat(braxton.roles()).containsExactly("banker");
    var greet = content.dialogue(braxton).orElseThrow().nodes().get("greet");
    assertThat(java.util.Objects.requireNonNull(greet).options())
        .extracting(option -> option.effect())
        .contains(
            new OptionEffect.RunAction("shops.diamond_exchange"),
            new OptionEffect.RunAction("shops.braxtons_exchange"));
    assertThat(braxton.trainer()).isEmpty();
  }

  @Test
  void noNpcStandsOrWalksInsideAPlayerShopParcel() {
    var parcels =
        YamlConfiguration.loadConfiguration(OWNED.resolve("parcels.yml").toFile())
            .getMapList("parcels");
    assertThat(parcels).isNotEmpty();
    var content = shipped();
    var spots = new LinkedHashMap<String, Spot>();
    content.npcs().values().forEach(npc -> spots.put("home of " + npc.id(), npc.home()));
    content.places().forEach((id, spot) -> spots.put("place " + id, spot));
    for (var parcel : parcels) {
      var area = (Map<?, ?>) Objects.requireNonNull(parcel.get("area"));
      // parcels.yml names Bukkit worlds; the server's main world "world" is minecraft:overworld.
      if (!"world".equals(area.get("world"))) {
        continue;
      }
      var from = (Map<?, ?>) Objects.requireNonNull(area.get("from"));
      var to = (Map<?, ?>) Objects.requireNonNull(area.get("to"));
      spots.forEach((label, spot) -> {
        var blockX = (int) Math.floor(spot.position().x());
        var blockZ = (int) Math.floor(spot.position().z());
        assertThat(
                "minecraft:overworld".equals(spot.world())
                    && between(blockX, from.get("x"), to.get("x"))
                    && between(blockZ, from.get("z"), to.get("z")))
            .as("%s inside parcel %s", label, parcel.get("id"))
            .isFalse();
      });
    }
  }

  @Test
  void everyNpcWearsItsOwnSignedSkin() {
    // Built-in skins repeat around town, and Bedrock players cannot see them.
    assertThat(
            shipped().npcs().values().stream()
                .filter(npc ->
                    !(npc.skin() instanceof Skin.Signed signed && signed.id().equals(npc.id())))
                .map(NpcDefinition::id))
        .isEmpty();
  }

  @Test
  void annaIsTheOnlyNpcInTheWelcomePlaza() {
    var content = shipped();
    var plaza = content.npc("anna").orElseThrow().home().position();
    assertThat(
            content.npcs().values().stream()
                .filter(npc -> npc.home().position().distance(plaza) < WELCOME_PLAZA_RADIUS)
                .map(NpcDefinition::id))
        .containsExactly("anna");
  }

  @Test
  void theShippedAmbienceMatchesTheShippedNpcsAndDialogues() {
    var content = shipped();
    var file = ConfigFiles.load(OWNED.resolve("npcs-ambience.yml"), AmbienceFile.class);
    var ambience =
        AmbienceCompiler.compile("npcs-ambience.yml", file, content)
            .fold(
                config -> config,
                problems -> {
                  throw new AssertionError(problems.toString());
                });
    var giftActions =
        ambience.gifts().values().stream()
            .map(AmbienceConfig.Gift::actionId)
            .collect(Collectors.toUnmodifiableSet());
    var actions =
        content.dialogues().values().stream()
            .flatMap(graph -> graph.nodes().values().stream())
            .flatMap(node -> node.options().stream())
            .map(option -> option.effect())
            .filter(OptionEffect.RunAction.class::isInstance)
            .map(effect -> ((OptionEffect.RunAction) effect).action())
            .collect(Collectors.toUnmodifiableSet());
    assertThat(actions).containsAll(giftActions);
    assertThat(actions.stream().filter(action -> action.startsWith("npcs.gift.")))
        .allMatch(giftActions::contains);
  }

  @Test
  void everyShopButtonOpensAShippedCatalog() throws IOException {
    Set<String> catalogs;
    try (var files = Files.list(OWNED.resolve("shops"))) {
      catalogs =
          files
              .map(file -> file.getFileName().toString())
              .filter(name -> name.endsWith(".yml"))
              .map(name -> name.substring(0, name.length() - ".yml".length()))
              .flatMap(id ->
                  java.util.stream.Stream.of("shops." + id.replace('-', '_'), "shops.open." + id))
              .collect(Collectors.toUnmodifiableSet());
    }
    var shopActions =
        shipped().dialogues().values().stream()
            .flatMap(graph -> graph.nodes().values().stream())
            .flatMap(node -> node.options().stream())
            .map(option -> option.effect())
            .filter(OptionEffect.RunAction.class::isInstance)
            .map(effect -> ((OptionEffect.RunAction) effect).action())
            .filter(action -> action.startsWith("shops."))
            .collect(Collectors.toUnmodifiableSet());
    assertThat(shopActions)
        .contains(
            "shops.storm_curiosities",
            "shops.travellers_outfitter",
            "shops.open.thaw-festival",
            "shops.open.winter-vigil")
        .allMatch(catalogs::contains);
  }

  private static boolean between(int value, @Nullable Object first, @Nullable Object second) {
    var a = ((Number) Objects.requireNonNull(first)).intValue();
    var b = ((Number) Objects.requireNonNull(second)).intValue();
    return Math.min(a, b) <= value && value <= Math.max(a, b);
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
    Files.writeString(data.resolve("npcs-presentation.yml"), "outfits: {}\npets: {}\n");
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
    Files.writeString(data.resolve("npcs-presentation.yml"), "outfits: {}\npets: {}\n");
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
