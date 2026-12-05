package com.shepherdjerred.thestorm.rwfbots.domain.director;

import static com.shepherdjerred.thestorm.rwfbots.domain.Fixtures.personality;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.rwfbots.app.Director;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.PersonalityCatalog;
import com.shepherdjerred.thestorm.rwfbots.domain.world.Kit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

/** Returning-face draft bias respects caps, exclusions, determinism, weights and uniform fills. */
final class ReturningDraftTest {

  private static final List<String> NAMES =
      List.of(
          "Alder", "Birch", "Cedar", "Dogwood", "Elmwood", "Fennel", "Gorse", "Hazel", "Indigo",
          "Juniper", "Kestrel", "Linden", "Maple", "Nettle", "Osprey", "Poplar", "Quince", "Rowan",
          "Spruce", "Thistle");

  private static PersonalityCatalog catalog(int count) {
    var personalities = new ArrayList<Personality>(count);
    for (var i = 0; i < count; i++) {
      var name = NAMES.get(i);
      var skill = 0.2 + 0.6 * i / Math.max(1, count - 1);
      personalities.add(personality(name.toLowerCase(Locale.ROOT), name, skill));
    }
    return new PersonalityCatalog(personalities);
  }

  private static Personality retired(String id, String name) {
    var base = personality(id, name, 0.5);
    return new Personality(
        base.id(),
        base.name(),
        base.skinValue(),
        base.skinSignature(),
        base.skill(),
        base.archetype(),
        base.leverOffsets(),
        base.kits(),
        base.roles(),
        base.style(),
        base.voice(),
        base.lines(),
        base.quirks(),
        base.rivals(),
        base.bio(),
        base.batch(),
        true);
  }

  private static long countReturning(List<Personality> drafted, Set<String> returningIds) {
    return drafted.stream().filter(p -> returningIds.contains(p.id())).count();
  }

  @Test
  void returningCapRespectsMinOfMaxReturningAndQuarterOfCount() {
    var catalog = catalog(20);
    var weights =
        Map.of(
            "alder", 1.0,
            "birch", 1.0,
            "cedar", 1.0,
            "dogwood", 1.0,
            "elmwood", 1.0,
            "fennel", 1.0);
    var returningIds = weights.keySet();

    for (var seed = 1L; seed <= 20; seed++) {
      // count < 4 => count / 4 == 0 => identical to unbiased draft
      var smallBiased =
          Draft.draft(catalog, 3, new Draft.Returning(weights, 2), new SplittableRandom(seed));
      var smallUnbiased = Draft.draft(catalog, 3, new SplittableRandom(seed));
      assertThat(smallBiased).isEqualTo(smallUnbiased);

      // count == 4, maxReturning == 2 => min(2, 1) == 1 => identical to maxReturning == 1
      var fourCapTwo =
          Draft.draft(catalog, 4, new Draft.Returning(weights, 2), new SplittableRandom(seed));
      var fourCapOne =
          Draft.draft(catalog, 4, new Draft.Returning(weights, 1), new SplittableRandom(seed));
      assertThat(fourCapTwo).isEqualTo(fourCapOne);
      assertThat(countReturning(fourCapTwo, returningIds)).isGreaterThanOrEqualTo(1);

      // count == 8, maxReturning == 2 => min(2, 2) == 2
      var eight =
          Draft.draft(catalog, 8, new Draft.Returning(weights, 2), new SplittableRandom(seed));
      assertThat(eight).hasSize(8).doesNotHaveDuplicates();
      assertThat(countReturning(eight, returningIds)).isGreaterThanOrEqualTo(2);

      // count == 12: maxReturning == 2 caps at 2, while maxReturning == 3 allows 3
      var twelveCapTwo =
          Draft.draft(catalog, 12, new Draft.Returning(weights, 2), new SplittableRandom(seed));
      var twelveCapThree =
          Draft.draft(catalog, 12, new Draft.Returning(weights, 3), new SplittableRandom(seed));
      assertThat(countReturning(twelveCapTwo, returningIds)).isGreaterThanOrEqualTo(2);
      assertThat(countReturning(twelveCapThree, returningIds)).isGreaterThanOrEqualTo(3);
    }
  }

  @Test
  void neverPicksRetiredOrExcludedPersonalitiesEvenWhenHeavilyWeighted() {
    var personalities = new ArrayList<>(catalog(12).all());
    personalities.add(retired("umber", "Umber"));
    var catalog = new PersonalityCatalog(personalities);
    var weights = Map.of("umber", 1000.0, "birch", 1000.0, "alder", 1.0);
    var request = new Draft.Request(catalog, Set.of("BIRCH"), 8, new Draft.Returning(weights, 2));

    for (var seed = 1L; seed <= 50; seed++) {
      var drafted = Draft.draft(request, new SplittableRandom(seed));
      assertThat(drafted).hasSize(8).doesNotHaveDuplicates();
      assertThat(drafted)
          .extracting(Personality::id)
          .doesNotContain("umber", "birch")
          .contains("alder");
    }
  }

  @Test
  void draftIsDeterministicForSameSeedAndZeroCapMatchesUnbiasedDraft() {
    var catalog = catalog(16);
    var weights = Map.of("alder", 2.0, "birch", 5.0, "cedar", 1.0);
    var request = new Draft.Request(catalog, Set.of("Hazel"), 8, new Draft.Returning(weights, 2));

    var first = Draft.draft(request, new SplittableRandom(17));
    var second = Draft.draft(request, new SplittableRandom(17));
    assertThat(first).isEqualTo(second);

    var zeroCap = new Draft.Request(catalog, Set.of("Hazel"), 8, new Draft.Returning(weights, 0));
    assertThat(Draft.draft(zeroCap, new SplittableRandom(17)))
        .isEqualTo(Draft.draft(catalog, Set.of("Hazel"), 8, new SplittableRandom(17)));
  }

  @Test
  void higherWeightReturningPersonalitiesAreFavoredStatistically() {
    var catalog = catalog(20);
    var returning = new Draft.Returning(Map.of("alder", 9.0, "birch", 1.0), 1);
    var random = new SplittableRandom(42);
    var alderCount = 0;
    var birchCount = 0;

    for (var draw = 0; draw < 2000; draw++) {
      var drafted = Draft.draft(catalog, 4, returning, random);
      for (var picked : drafted) {
        if (picked.id().equals("alder")) {
          alderCount++;
        } else if (picked.id().equals("birch")) {
          birchCount++;
        }
      }
    }

    assertThat(alderCount).isGreaterThan(1600);
    assertThat(alderCount).isGreaterThan(birchCount * 2);
  }

  @Test
  void nonReturningSlotsAreDrawnUniformly() {
    var catalog = catalog(12);
    var returning = new Draft.Returning(Map.of("alder", 1.0, "birch", 1.0), 2);
    var random = new SplittableRandom(99);
    var counts = new HashMap<String, Integer>();

    for (var draw = 0; draw < 5000; draw++) {
      var drafted = Draft.draft(catalog, 8, returning, random);
      for (var picked : drafted) {
        counts.merge(picked.id(), 1, Integer::sum);
      }
    }

    assertThat(counts).containsEntry("alder", 5000).containsEntry("birch", 5000);
    for (var i = 2; i < 12; i++) {
      var id = NAMES.get(i).toLowerCase(Locale.ROOT);
      assertThat(counts.getOrDefault(id, 0)).as("uniform count for %s", id).isBetween(2750, 3250);
    }
  }

  @Test
  void invalidReturningWeightsAndNegativeCapsAreRejected() {
    assertThatThrownBy(() -> new Draft.Returning(Map.of(), -1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Draft.Returning(Map.of("alder", 0.0), 1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Draft.Returning(Map.of("alder", -1.0), 1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Draft.Returning(Map.of("alder", Double.NaN), 1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Draft.Returning(Map.of("alder", Double.POSITIVE_INFINITY), 1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Draft.Returning(Map.of("alder", -0.5), 1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Draft.Returning(Map.of("alder", 1.0), -1))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void directorPassesReturningBiasThroughToDraftAndDefaultsToNone() {
    var catalog = catalog(12);
    var request =
        new Director.Request(catalog, Map.of(), List.of(), 8, Set.of(), Set.of(Kit.TROOPER), 2, 0);
    var returning = new Draft.Returning(Map.of("alder", 5.0, "birch", 5.0), 2);
    for (var seed = 1L; seed <= 20; seed++) {
      var pick = Director.pick(request, returning, new SplittableRandom(seed));
      assertThat(pick.bots()).extracting(bot -> bot.personality().id()).contains("alder", "birch");
    }
  }
}
