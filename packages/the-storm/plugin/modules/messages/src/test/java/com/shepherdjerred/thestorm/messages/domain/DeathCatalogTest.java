package com.shepherdjerred.thestorm.messages.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.messages.config.DeathCatalogConfig;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.SplittableRandom;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class DeathCatalogTest {
  private static final Killer NONE = new Killer.None();
  private static final DeathFacts.Weapon UNKNOWN = DeathFacts.Weapon.UNKNOWN;

  @Test
  void exactAttackWinsAndSignatureCauseSurvivesMobAttribution() {
    var pools = pools();
    var skeleton = new Killer.Mob("skeleton");
    pools.put("mob.skeleton", tones());
    pools.put("mob.skeleton.arrow", tones());
    var catalog = new DeathCatalog(pools);
    assertThat(catalog.keyFor(facts("arrow", skeleton))).isEqualTo("mob.skeleton.arrow");
    assertThat(catalog.keyFor(facts("mob_attack", skeleton))).isEqualTo("mob.skeleton");
    assertThat(catalog.keyFor(facts("arrow", new Killer.Mob("stray")))).isEqualTo("mob.any");
    assertThat(catalog.keyFor(facts("sonic_boom", new Killer.Mob("warden"))))
        .isEqualTo("cause.sonic_boom");
    assertThat(catalog.keyFor(facts("arrow", new Killer.Player()))).isEqualTo("player.any");
    assertThat(catalog.keyFor(facts("player_attack", new Killer.Npc()))).isEqualTo("npc.any");
    assertThat(catalog.keyFor(facts("fall", new Killer.Npc()))).isEqualTo("cause.fall");
  }

  @Test
  void exactBlockPrecedesRawDamageAndDimension() {
    var pools = pools();
    pools.put("block.sand", tones());
    pools.put("exact.falling_block", tones());
    pools.put("dimension.nether.falling_block", tones());
    var catalog = new DeathCatalog(pools);
    var facts =
        new DeathFacts(
            "minecraft:falling_block",
            NONE,
            "nether",
            Optional.of("sand"),
            UNKNOWN,
            false,
            Optional.empty());
    assertThat(catalog.keyFor(facts)).isEqualTo("block.sand");
    assertThat(catalog.keyFor(facts("falling_block", NONE))).isEqualTo("exact.falling_block");
  }

  @Test
  void onlyEnvironmentalHazardsUseRecentHits() {
    var pools = pools();
    pools.put("sequence.shot.fall", tones());
    var catalog = new DeathCatalog(pools);
    assertThat(catalog.keyFor(afterShot("fall", NONE))).isEqualTo("sequence.shot.fall");
    assertThat(catalog.keyFor(afterShot("arrow", new Killer.Mob("skeleton")))).isEqualTo("mob.any");
    assertThat(catalog.keyFor(afterShot("fall", new Killer.Player()))).isEqualTo("player.any");
  }

  private static DeathFacts afterShot(String damage, Killer killer) {
    return new DeathFacts(
        "minecraft:" + damage,
        killer,
        "overworld",
        Optional.empty(),
        UNKNOWN,
        false,
        Optional.of(DeathFacts.Sequence.SHOT));
  }

  @Test
  void everyPercentileGoesToTheIntendedTone() {
    for (int i = 0; i < 100; i++) {
      int percentile = i;
      RandomGenerator random =
          new RandomGenerator() {
            @Override
            public long nextLong() {
              throw new AssertionError();
            }

            @Override
            public int nextInt(int bound) {
              assertThat(bound).isEqualTo(100);
              return percentile;
            }
          };
      var expected =
          i < 50
              ? DeathTones.Tone.PLAIN
              : i < 85 ? DeathTones.Tone.PLAYFUL : DeathTones.Tone.THROWBACK;
      assertThat(DeathTones.Tone.draw(random)).isEqualTo(expected);
    }
  }

  @Test
  void seededSelectionCanReachAllLinesInAllVoices() {
    var selection = new HashSet<String>();
    var pools = pools();
    var plain = TemplatePool.parse(List.of("One", "Two", "Three"));
    var playful = TemplatePool.parse(List.of("Four"));
    var classic = TemplatePool.parse(List.of("Five"));
    pools.put("cause.fall", new DeathTones(plain, playful, classic));
    var catalog = new DeathCatalog(pools);
    var random = new SplittableRandom(2014);
    for (int i = 0; i < 100; i++) {
      selection.add(catalog.pick(facts("fall", NONE), random).source());
    }
    assertThat(selection).containsExactlyInAnyOrder("One", "Two", "Three", "Four", "Five");
  }

  @Test
  void rejectsMissingMandatoryCoverage() {
    var pools = pools();
    pools.remove("cause.freeze");
    assertThatThrownBy(() -> new DeathCatalog(pools)).hasMessageContaining("cause.freeze");
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "exact.fal",
        "cause.contact",
        "mob.minecraft:skeleton",
        "player.bolts",
        "sequence.shot.arrow",
        "dimension.moon.fall",
        "block.glass",
        "npc.rowan",
        "mob.any.arrow"
      })
  void rejectsAnInvalidKey(String key) {
    var pools = pools();
    pools.put(key, tones());
    assertThatThrownBy(() -> new DeathCatalog(pools)).isInstanceOf(IllegalArgumentException.class);
  }

  @ParameterizedTest
  @ValueSource(
      strings = {"cause.fall", "mob.any", "player.any", "player.unarmed", "sequence.hit.lava"})
  void onlyWeaponEvidenceMayNameTheWeapon(String key) {
    var pools = pools();
    var bad = TemplatePool.parse(List.of("{weapon}"));
    pools.put(key, new DeathTones(bad, bad, bad));
    assertThatThrownBy(() -> new DeathCatalog(pools)).hasMessageContaining("cannot use {weapon}");
  }

  @Test
  void refusesEmptyPoolsOrADuplicateAcrossFiles() {
    assertThatThrownBy(() -> TemplatePool.parse(List.of()))
        .isInstanceOf(IllegalArgumentException.class);
    var lines = List.of("{player} drowned");
    var config =
        new DeathCatalogConfig(
            Map.of("cause.drowning", new DeathCatalogConfig.Voices(lines, lines, lines)));
    assertThatThrownBy(() -> DeathCatalogConfig.combine(List.of(config, config)))
        .hasMessageContaining("duplicate death pool");
  }

  @Test
  void everyShippedPoolCanWinSelection() {
    var root = Path.of("../../../server/owned/plugins/TheStorm");
    var catalog =
        DeathCatalogConfig.combine(
            DeathCatalogConfig.FILES.stream()
                .map(file -> ConfigFiles.load(root.resolve(file), DeathCatalogConfig.class))
                .toList());
    var winners = new HashSet<String>();
    for (String damage : DeathCause.knownDamageTypes()) {
      coverEnvironment(catalog, damage, winners);
      coverCombat(catalog, damage, winners);
    }
    assertThat(winners).containsExactlyInAnyOrderElementsOf(catalog.pools().keySet());
  }

  private static void coverEnvironment(
      DeathCatalog catalog, String damage, java.util.Set<String> winners) {
    for (var dimension : List.of("overworld", "nether", "end", "other")) {
      winners.add(
          catalog.keyFor(
              new DeathFacts(
                  damage, NONE, dimension, Optional.empty(), UNKNOWN, false, Optional.empty())));
    }
    for (String block : DeathFacts.BLOCKS) {
      winners.add(
          catalog.keyFor(
              new DeathFacts(
                  damage,
                  NONE,
                  "overworld",
                  Optional.of(block),
                  UNKNOWN,
                  false,
                  Optional.empty())));
    }
    for (var event : DeathFacts.Sequence.values()) {
      winners.add(
          catalog.keyFor(
              new DeathFacts(
                  damage,
                  NONE,
                  "overworld",
                  Optional.empty(),
                  UNKNOWN,
                  false,
                  Optional.of(event))));
    }
  }

  private static void coverCombat(
      DeathCatalog catalog, String damage, java.util.Set<String> winners) {
    winners.add(
        catalog.keyFor(
            new DeathFacts(
                damage, NONE, "overworld", Optional.empty(), UNKNOWN, true, Optional.empty())));
    for (var weapon : DeathFacts.Weapon.values()) {
      winners.add(
          catalog.keyFor(
              new DeathFacts(
                  damage,
                  new Killer.Player(),
                  "overworld",
                  Optional.empty(),
                  weapon,
                  false,
                  Optional.empty())));
    }
    winners.add(
        catalog.keyFor(
            new DeathFacts(
                damage,
                new Killer.Npc(),
                "overworld",
                Optional.empty(),
                UNKNOWN,
                false,
                Optional.empty())));
    var mobs = new HashSet<>(catalog.mobTypes());
    // Include a real attacker whose generic attacks use the shared mob catalog.
    mobs.add("panda");
    for (String mob : mobs) {
      winners.add(
          catalog.keyFor(
              new DeathFacts(
                  damage,
                  new Killer.Mob(mob),
                  "overworld",
                  Optional.empty(),
                  UNKNOWN,
                  false,
                  Optional.empty())));
    }
  }

  private static DeathFacts facts(String damage, Killer killer) {
    return new DeathFacts(
        "minecraft:" + damage,
        killer,
        "overworld",
        Optional.empty(),
        UNKNOWN,
        false,
        Optional.empty());
  }

  private static Map<String, DeathTones> pools() {
    var pools = new HashMap<String, DeathTones>();
    Arrays.stream(DeathCause.values()).forEach(cause -> pools.put("cause." + cause.key(), tones()));
    pools.put("player.any", tones());
    pools.put("npc.any", tones());
    pools.put("mob.any", tones());
    return pools;
  }

  private static DeathTones tones() {
    var pool = TemplatePool.parse(List.of("{player} died"));
    return new DeathTones(pool, pool, pool);
  }
}
