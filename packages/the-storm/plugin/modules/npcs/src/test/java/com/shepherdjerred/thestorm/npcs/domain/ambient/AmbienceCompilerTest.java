package com.shepherdjerred.thestorm.npcs.domain.ambient;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceFile.BanterEntry;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceFile.GiftEntry;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceFile.ProfileEntry;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentProblem;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

final class AmbienceCompilerTest {

  private static final Set<String> NPCS = Set.of("malachi", "nat");

  private static AmbienceFile validFile() {
    return new AmbienceFile(
        16.0,
        12.0,
        7.0,
        5.0,
        25,
        120,
        240,
        180,
        300,
        Map.of("malachi", new ProfileEntry("oven_smoke", List.of("Fresh loaves!"))),
        Map.of(
            "malachi",
            new GiftEntry(
                "npcs.gift.bakery_bread", "BREAD", 1, true, "Take a loaf!", "Back tomorrow!")),
        List.of(new BanterEntry("nat", "malachi", "Long day?", "Every loaf sold!")));
  }

  @Test
  void compilesValidAmbienceFile() {
    var result = AmbienceCompiler.compile("npcs-ambience.yml", validFile(), NPCS);
    var config =
        result.fold(
            value -> value,
            problems -> {
              throw new AssertionError(problems.toString());
            });
    assertThat(java.util.Objects.requireNonNull(config.profiles().get("malachi")).effect())
        .isEqualTo(AmbientEffect.OVEN_SMOKE);
    assertThat(java.util.Objects.requireNonNull(config.gifts().get("malachi")).actionId())
        .isEqualTo("npcs.gift.bakery_bread");
    assertThat(config.banter()).hasSize(1);
  }

  @Test
  void rejectsUnknownNpcsInvalidEffectsAmountsActionsAndBanter() {
    var broken =
        new AmbienceFile(
            0.0,
            12.0,
            7.0,
            5.0,
            0,
            200,
            100,
            180,
            300,
            Map.of(
                "ghost", new ProfileEntry("lava_jets", List.of(" ")),
                "malachi", new ProfileEntry("oven_smoke", List.of(""))),
            Map.of(
                "malachi",
                new GiftEntry("bad_action", "", 0, true, " ", " "),
                "nat",
                new GiftEntry("npcs.gift.dup", "COOKIE", 17, false, "Hi", "Later")),
            List.of(
                new BanterEntry("nat", "nat", "", " "), new BanterEntry("nat", "ghost", "a", "b")));

    var problems =
        switch (AmbienceCompiler.compile("npcs-ambience.yml", broken, NPCS)) {
          case Result.Ok<AmbienceConfig, List<ContentProblem>> _ -> List.<String>of();
          case Result.Err<AmbienceConfig, List<ContentProblem>>(var errs) ->
              errs.stream().map(ContentProblem::toString).toList();
        };

    assertThat(problems)
        .anyMatch(p -> p.contains("particleRadius"))
        .anyMatch(p -> p.contains("playerQuietSeconds"))
        .anyMatch(p -> p.contains("barkCooldownMaxSeconds"))
        .anyMatch(p -> p.contains("profiles.ghost: unknown NPC id ghost"))
        .anyMatch(p -> p.contains("profiles.ghost.effect"))
        .anyMatch(p -> p.contains("profiles.malachi.barks[0]"))
        .anyMatch(p -> p.contains("gifts.malachi.actionId"))
        .anyMatch(p -> p.contains("gifts.malachi.material"))
        .anyMatch(p -> p.contains("gifts.malachi.amount"))
        .anyMatch(p -> p.contains("gifts.nat.amount"))
        .anyMatch(p -> p.contains("banter[0].second: banter requires two different NPCs"))
        .anyMatch(p -> p.contains("banter[1].second: unknown NPC id ghost"));
  }
}
