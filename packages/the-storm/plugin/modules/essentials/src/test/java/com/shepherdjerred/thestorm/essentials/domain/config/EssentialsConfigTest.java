package com.shepherdjerred.thestorm.essentials.domain.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.essentials.domain.kit.Kit;
import com.shepherdjerred.thestorm.essentials.domain.kit.KitItem;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.ZoneId;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class EssentialsConfigTest {

  /** The file the server ships, relative to this module's project directory. */
  static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/essentials.yml");

  static String shipped() throws IOException {
    return Files.readString(SHIPPED);
  }

  static Result<EssentialsConfig, List<Problem>> parse(String yaml) {
    return StrictYaml.parse("essentials.yml", yaml, EssentialsConfig.class);
  }

  static EssentialsConfig parsed(String yaml) {
    return parse(yaml)
        .fold(
            config -> config,
            problems -> {
              throw new AssertionError(problems);
            });
  }

  static List<Problem> problems(String yaml) {
    return parse(yaml).fold(config -> List.of(), problems -> problems);
  }

  @Test
  void theShippedFileParses() throws IOException {
    var config = parsed(shipped());

    assertThat(config.teleports().warmup()).isEqualTo(Duration.ofSeconds(3));
    assertThat(config.teleports().pricing().rtpFreeFor()).isEqualTo(Duration.ofDays(7));
    var freeSpawn = config.teleports().pricing().freeSpawn();
    assertThat(freeSpawn.perDay()).isEqualTo(1);
    assertThat(freeSpawn.dailyResetZone()).isEqualTo("America/Los_Angeles");
    assertThat(freeSpawn.zone()).isEqualTo(ZoneId.of("America/Los_Angeles"));
    var ramp = config.teleports().pricing().ramp();
    assertThat(ramp.resetAfter()).isEqualTo(Duration.ofMinutes(20));
    assertThat(ramp.crystalsPerTrip()).isEqualTo(10);
    assertThat(ramp.maximumSurcharge()).isEqualTo(50);
    assertThat(config.teleports().pricing().prices().of(TeleportKind.HOME).cost()).isEqualTo(25);
    assertThat(config.homeLimit()).isPositive();
    assertThat(config.afkTimeout()).isEqualTo(Duration.ofMinutes(15));
    assertThat(config.idleExemptPlayers())
        .containsExactly(java.util.UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0"));
    assertThat(config.kits().starter()).isEqualTo("starter");
  }

  @Test
  void kitDescribesTheShippedStarterKit() throws IOException {
    var lines =
        com.shepherdjerred.thestorm.essentials.domain.kit.KitGuide.lines(
            parsed(shipped()).kits().starterKit());

    assertThat(lines.get(1))
        .isEqualTo(
            "It holds iron sword, iron pickaxe, iron axe, iron shovel, iron hoe, white bed, 16"
                + " cooked porkchop and the book \"Welcome to The Storm\".");
  }

  @Test
  void theStarterKitMatchesThePlan() throws IOException {
    var starter = parsed(shipped()).kits().starterKit();

    assertThat(starter.once()).isTrue();
    assertThat(starter.items())
        .extracting(KitItem::material)
        .containsExactly(
            "IRON_SWORD",
            "IRON_PICKAXE",
            "IRON_AXE",
            "IRON_SHOVEL",
            "IRON_HOE",
            "WHITE_BED",
            "COOKED_PORKCHOP");
    assertThat(starter.books())
        .singleElement()
        .satisfies(book -> assertThat(book.title()).isEqualTo("Welcome to The Storm"));
  }

  @Test
  void theGuideUsesTheDeliveredWelcomeBookAndExplainsRealProtectionAndTravel() throws IOException {
    var config = parsed(shipped());
    assertThat(config.kits().guide()).isSameAs(config.kits().starterKit().books().getFirst());
    var pages = config.kits().guide().pages();
    assertThat(pages).hasSize(4);
    assertThat(pages.getFirst())
        .contains("Travel Compass", "/guide")
        .doesNotContain("/claim", "/sethome", "/rules");
    assertThat(String.join("\n", pages.subList(1, pages.size())))
        .contains("/rules", "/sethome", "/camp", "/claim", "/pvp on", "/graves", "/perks");
    assertThat(pages.getLast())
        .contains("/ticket <problem>", "/feedback <idea>", "Or ask in chat!", "#feedback");
    assertThat(config.kits().starterKit().items().getLast().amount()).isEqualTo(16);
    assertThat(config.spawn().yaw()).isEqualTo(90);
  }

  @Test
  void aMissingGuideFailsAtStartupInsteadOfHidingTheBrokenStarterContract() {
    var kit =
        new Kit(
            List.of(new KitItem("BREAD", 1, Optional.empty(), Map.of())),
            List.of(),
            Duration.ZERO,
            true);
    var settings = new KitSettings("starter", Map.of("starter", kit));
    assertThatThrownBy(settings::guide)
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("exactly one welcome book");
  }

  @Test
  void theRulesAreTheOfficialRulesWithTheChatPointersAndTheAiDisclosure() throws IOException {
    var rules = parsed(shipped()).rules();
    var text = String.join("\n", rules.pages()).toLowerCase(Locale.ROOT);

    assertThat(rules.pages()).hasSizeBetween(2, 3);
    assertThat(text)
        .contains("1. no griefing", "roll griefing back")
        .contains("unlocked chests are fair game", "locked containers are off-limits")
        .contains("animals, pets or villagers")
        .contains("no harassment", "following, trapping")
        .contains("pvp starts off", "spawn is pvp-free", "/pvp on", "once a week")
        .contains("no hacks or bug exploits")
        .contains("/war", "/channels", "ai provider");
  }

  @Test
  void unknownKeysAreRejected() throws IOException {
    var yaml = shipped() + "\nsurprise: true\n";

    assertThat(problems(yaml))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("surprise"));
  }

  @Test
  void missingKeysAreRejected() throws IOException {
    var yaml = shipped().replace("homeLimit: 3\n", "");

    assertThat(problems(yaml))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("homeLimit"));
  }

  @Test
  void invariantsAreCheckedWithTheirPath() throws IOException {
    var yaml = shipped().replace("backHistorySize: 5", "backHistorySize: 0");

    assertThat(problems(yaml))
        .singleElement()
        .satisfies(p -> assertThat(p.path()).isEqualTo("teleports"));
  }

  @Test
  void theStarterKitMustExist() {
    var kit =
        new Kit(
            List.of(new KitItem("BREAD", 1, Optional.empty(), Map.of())),
            List.of(),
            Duration.ZERO,
            true);

    assertThatThrownBy(() -> new KitSettings("missing", Map.of("starter", kit)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new KitSettings("Starter", Map.of("Starter", kit)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(new KitSettings("starter", Map.of("starter", kit)).starterKit()).isEqualTo(kit);
  }

  @Test
  void limitsAreBounded() throws IOException {
    assertThat(problems(shipped().replace("homeLimit: 3", "homeLimit: 0"))).hasSize(1);
    assertThat(problems(shipped().replace("afkTimeout: PT15M", "afkTimeout: PT0S"))).hasSize(1);
    assertThat(problems(shipped().replace("tpaTimeout: PT1M", "tpaTimeout: PT0S"))).hasSize(1);
    assertThat(problems(shipped().replace("warmup: PT3S", "warmup: PT-1S"))).hasSize(1);
    assertThat(problems(shipped().replace("perDay: 1", "perDay: -1"))).hasSize(1);
    var badZone =
        shipped().replace("dailyResetZone: America/Los_Angeles", "dailyResetZone: Mars/Olympus");
    assertThat(problems(badZone)).hasSize(1);
    var missingFreeSpawn =
        shipped()
            .replace(
                """
                    freeSpawn:
                      perDay: 1
                      dailyResetZone: America/Los_Angeles
                """,
                "");
    assertThat(problems(missingFreeSpawn)).hasSize(1);
  }
}
