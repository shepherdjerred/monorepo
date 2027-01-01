package com.shepherdjerred.thestorm.towns.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import java.nio.file.Path;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class TownsConfigTest {

  /** The file the server actually ships, relative to this module's project directory. */
  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/towns.yml");

  private static final String VALID =
      """
      claims:
        worlds: [world]
        buffer: 2
        expansion:
          distances: { town: 10, core: 15, warning: 20 }
          maxRadius: 10
          # Leave one chunk open on either side of each Nether axis.
          route: { world: world_nether, corridorWidth: 1 }
          outpostPrices: [1500, 5000, 10000]
        limits:
          base: 16
          governorBonus: [8, 16, 32, 48, 64]
        defaultFlags: [PUBLIC_SWITCHES]
        autoClaim:
          blocks: 8
      camps:
        chunks: 16
        members: 8
        protection:
          - {activeDays: 0, days: 7}
          - {activeDays: 3, days: 14}
          - {activeDays: 30, days: 90}
        warnDays: 2
        settleBlocks: 24
        settleStayMinutes: 5
      membership:
        inviteExpiryMinutes: 1440
        transferConfirmSeconds: 60
      locks:
        maxPerPlayer: 64
        autoLockOnPlace: true
        autocloseSeconds: 2
        lockCost: 0
        magnetRadius: 3
        expireDays: 30
      pvp:
        toggleCooldownHours: 168
        combatLockSeconds: 30
      denialCooldownMillis: 2000
      grief:
        witherBufferChunks: 8
        raidRadiusBlocks: 64
        thrownItemMemoryTicks: 100
      spawnRadiusBlocks: 32
      regions:
        - id: spawn
          name: Spawn
          profile: SAFE
          areas:
            chunks:
              - world: world
                from: {x: -4, z: -4}
                to: {x: 3, z: 3}
            cuboids: []
          allow:
            - action: INTERACT
              subjects: [DOOR]
          mobSpawns:
            limited: false
            allow: []
      """;

  private static boolean parses(String yaml) {
    return StrictYaml.parse("towns.yml", yaml, TownsConfig.class).isOk();
  }

  @Test
  void theShippedFileProtectsTheMeasuredTownAndArena() {
    var config = ConfigFiles.load(SHIPPED, TownsConfig.class);

    assertThat(config.regions())
        .extracting(com.shepherdjerred.thestorm.towns.domain.region.AdminRegion::id)
        .containsExactly(
            "spawn",
            "arena",
            "settlement",
            "rustworks",
            "the-pit",
            "copper-gulch",
            "fort-ember",
            "skylands-towers");
    assertThat(config.claims().worlds())
        .containsExactlyInAnyOrder("world", "frontier", "map2", "skylands");
    assertThat(config.claims().defaultFlags()).containsExactly(ClaimFlag.PVP);
    assertThat(config.claims().autoClaim().blocks()).isEqualTo(8);
    assertThat(config.camps().idleFor(1)).isEqualTo(java.time.Duration.ofDays(7));
    assertThat(config.camps().idleFor(30)).isEqualTo(java.time.Duration.ofDays(90));
    for (var id : Set.of("settlement", "rustworks")) {
      var region =
          config.regions().stream()
              .filter(value -> value.id().equals(id))
              .findFirst()
              .orElseThrow();
      assertThat(region.areas().all()).allSatisfy(area -> assertThat(area.world()).isEqualTo(id));
    }
  }

  @Test
  void spawnDistrictProtectsAllThreeCourtsBetweenMatches() {
    var config = ConfigFiles.load(SHIPPED, TownsConfig.class);
    var index = new com.shepherdjerred.thestorm.towns.domain.region.RegionIndex(config.regions());
    assertThat(index.at("frontier", 800, 66, 700)).isEmpty();
    assertThat(index.at("world", 40, 70, 169)).isEmpty();
    assertThat(index.at("world", -16, 60, 170)).contains(index.byId("the-pit").orElseThrow());
    assertThat(index.at("world", 10, 88, 194)).contains(index.byId("the-pit").orElseThrow());
    assertThat(index.at("world", 67, 71, 166)).contains(index.byId("copper-gulch").orElseThrow());
    assertThat(index.at("world", 107, 99, 198)).contains(index.byId("copper-gulch").orElseThrow());
    assertThat(index.at("world", 13, 65, 224)).contains(index.byId("fort-ember").orElseThrow());
    assertThat(index.at("world", 67, 93, 268)).contains(index.byId("fort-ember").orElseThrow());
    for (var id : Set.of("the-pit", "copper-gulch", "fort-ember")) {
      var ring = index.byId(id).orElseThrow();
      assertThat(ring.profile())
          .isEqualTo(com.shepherdjerred.thestorm.towns.domain.region.RegionProfile.ARENA);
      assertThat(ring.allow())
          .extracting(rule -> rule.action().name())
          .containsExactly("TELEPORT_INTO");
      assertThat(ring.mobSpawns().allows("NATURAL")).isFalse();
      var box = ring.areas().cuboids().getFirst();
      var x = (box.from().x() + box.to().x()) / 2;
      var y = box.from().y() + 12;
      for (var sx : Set.of(x - 6, x + 6)) {
        for (var sz : Set.of(box.from().z() + 3, box.to().z() - 3)) {
          assertThat(index.at("world", sx, y, sz)).contains(ring);
        }
      }
    }
  }

  @Test
  void aValidDocumentParses() {
    var config = StrictYaml.parse("towns.yml", VALID, TownsConfig.class);

    assertThat(config.isOk()).isTrue();
    Set<ClaimFlag> flags = config.fold(c -> c.claims().defaultFlags(), problems -> Set.of());
    assertThat(flags).containsExactly(ClaimFlag.PUBLIC_SWITCHES);
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "denialCooldownMillis: 2000\n",
        "spawnRadiusBlocks: 32\n",
        "    profile: SAFE\n",
        "  thrownItemMemoryTicks: 100\n",
        "  autoLockOnPlace: true\n",
        "  autocloseSeconds: 2\n",
        "  lockCost: 0\n",
        "  magnetRadius: 3\n",
        "  expireDays: 30\n",
        "  toggleCooldownHours: 168\n",
        "  combatLockSeconds: 30\n",
        """
          protection:
            - {activeDays: 0, days: 7}
            - {activeDays: 3, days: 14}
            - {activeDays: 30, days: 90}
        """,
        "  warnDays: 2\n",
        "    limited: false\n",
        "  governorBonus: [8, 16, 32, 48, 64]\n",
        "  buffer: 2\n",
        "  autoClaim:\n    blocks: 8\n",
        "        subjects: [DOOR]\n",
        "      cuboids: []\n",
      })
  void missingKeysAreRejected(String line) {
    assertThat(parses(VALID.replace(line, ""))).isFalse();
  }

  @Test
  void theRaidRadiusRoundsUpToWholeChunks() {
    assertThat(new GriefLimits(8, 64, 100).raidRadiusChunks()).isEqualTo(4);
    assertThat(new GriefLimits(8, 65, 100).raidRadiusChunks()).isEqualTo(5);
    assertThat(new GriefLimits(8, 0, 100).raidRadiusChunks()).isZero();
  }

  @Test
  void unknownKeysAreRejected() {
    assertThat(parses(VALID + "wilderness: true\n")).isFalse();
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "defaultFlags: [PUBLIC_SWITCHES]|defaultFlags: [FLYING]",
        "subjects: [DOOR]|subjects: [DOOR, ANY]",
        "subjects: [DOOR]|subjects: [CHAIR]",
        "action: INTERACT|action: FLY",
        "buffer: 2|buffer: -1",
        "buffer: 2|buffer: 17",
        "base: 16|base: 0",
        "governorBonus: [8, 16, 32, 48, 64]|governorBonus: [8, 16, 32, 48]",
        "governorBonus: [8, 16, 32, 48, 64]|governorBonus: [8, 16, 4, 48, 64]",
        "governorBonus: [8, 16, 32, 48, 64]|governorBonus: [-1, 16, 32, 48, 64]",
        "inviteExpiryMinutes: 1440|inviteExpiryMinutes: 0",
        "transferConfirmSeconds: 60|transferConfirmSeconds: 0",
        "maxPerPlayer: 64|maxPerPlayer: 0",
        "autoLockOnPlace: true|autoLockOnPlace: maybe",
        "autocloseSeconds: 2|autocloseSeconds: 0",
        "lockCost: 0|lockCost: -1",
        "magnetRadius: 3|magnetRadius: 0",
        "expireDays: 30|expireDays: 0",
        "toggleCooldownHours: 168|toggleCooldownHours: -1",
        "combatLockSeconds: 30|combatLockSeconds: -1",
        "{activeDays: 0, days: 7}|{activeDays: 1, days: 7}",
        "{activeDays: 3, days: 14}|{activeDays: 3, days: 7}",
        "{activeDays: 3, days: 14}|{activeDays: 30, days: 14}",
        "{activeDays: 3, days: 14}|{activeDays: 3}",
        "warnDays: 2|warnDays: 7",
        "warnDays: 2|warnDays: -1",
        "blocks: 8|blocks: 0",
        "blocks: 8|blocks: many",
        "limited: false|limited: maybe",
        "allow: []|allow: [CUSTOM]",
        "limited: false\n      allow: []|limited: true\n      allow: [not a reason]",
        "worlds: [world]|worlds: []",
        "raidRadiusBlocks: 64|raidRadiusBlocks: 300",
        "thrownItemMemoryTicks: 100|thrownItemMemoryTicks: -1",
        "witherBufferChunks: 8|witherBufferChunks: 17",
        "denialCooldownMillis: 2000|denialCooldownMillis: -5",
        "from: {x: -4, z: -4}|from: {x: 5, z: -4}",
        "id: spawn|id: Spawn",
        "spawnRadiusBlocks: 32|spawnRadiusBlocks: 0",
        "profile: SAFE|profile: SAFISH",
        "to: {x: 3, z: 3}|to: {x: 300, z: 300}",
      })
  void invalidValuesAreRejected(String replacement) {
    var parts = replacement.split("\\|", -1);
    assertThat(parses(VALID.replace(parts[0], parts[1]))).isFalse();
  }

  @Test
  void regionIdsMustBeUnique() {
    var twice =
        VALID
            + """
              - id: spawn
                name: Again
                profile: SAFE
                areas:
                  chunks: []
                  cuboids:
                    - world: world
                      from: {x: 0, y: 0, z: 0}
                      to: {x: 1, y: 1, z: 1}
                allow: []
                mobSpawns:
                  limited: false
                  allow: []
            """;
    assertThat(parses(twice)).isFalse();
  }
}
