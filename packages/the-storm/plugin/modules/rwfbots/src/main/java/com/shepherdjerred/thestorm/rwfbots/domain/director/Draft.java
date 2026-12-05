package com.shepherdjerred.thestorm.rwfbots.domain.director;

import static java.util.Comparator.comparing;

import com.shepherdjerred.thestorm.rwfbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.PersonalityCatalog;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.random.RandomGenerator;
import java.util.stream.Collectors;

/** Picks the personalities for a match. */
public final class Draft {

  private Draft() {}

  /**
   * Bias toward previously seen personalities when drafting a match.
   *
   * @param weights finite positive weight per returning personality id
   * @param maxReturning upper bound on returning picks (further capped at {@code count / 4})
   */
  public record Returning(Map<String, Double> weights, int maxReturning) {

    /** No returning-face bias; every slot is drawn uniformly. */
    public static final Returning NONE = new Returning(Map.of(), 0);

    public Returning {
      weights = Map.copyOf(weights);
      if (maxReturning < 0) {
        throw new IllegalArgumentException("maxReturning must not be negative: " + maxReturning);
      }
      for (var entry : weights.entrySet()) {
        var weight = entry.getValue();
        if (!Double.isFinite(weight) || weight <= 0) {
          throw new IllegalArgumentException(
              "returning weight must be finite and positive for " + entry.getKey() + ": " + weight);
        }
      }
    }
  }

  /**
   * Inputs for a returning-biased draft.
   *
   * @param catalog the validated personality catalog
   * @param excludedNames in-game names that may not be drafted, compared case-insensitively
   * @param count how many distinct personalities to draft
   * @param returning returning-face weights and cap
   */
  public record Request(
      PersonalityCatalog catalog, Set<String> excludedNames, int count, Returning returning) {

    public Request {
      excludedNames = Set.copyOf(excludedNames);
    }
  }

  /**
   * {@code count} distinct active personalities, uniformly at random from {@code random}. The
   * catalog must have enough.
   */
  public static List<Personality> draft(
      PersonalityCatalog catalog, int count, RandomGenerator random) {
    return draft(catalog, Set.of(), count, random);
  }

  /** Drafts from a validated catalog without revalidating a subset whose rivals may be excluded. */
  public static List<Personality> draft(
      PersonalityCatalog catalog, Set<String> excludedNames, int count, RandomGenerator random) {
    return draft(new Request(catalog, excludedNames, count, Returning.NONE), random);
  }

  /**
   * Drafts {@code count} distinct active personalities with returning-face bias, without name
   * exclusions.
   */
  public static List<Personality> draft(
      PersonalityCatalog catalog, int count, Returning returning, RandomGenerator random) {
    return draft(new Request(catalog, Set.of(), count, returning), random);
  }

  /**
   * Drafts {@code request.count()} distinct active personalities, sampling up to {@code
   * min(maxReturning, count / 4)} returning faces without replacement by weight and filling the
   * remaining slots uniformly from the rest of the eligible pool.
   */
  public static List<Personality> draft(Request request, RandomGenerator random) {
    var excluded =
        request.excludedNames().stream()
            .map(n -> n.toLowerCase(Locale.ROOT))
            .collect(Collectors.toUnmodifiableSet());
    var pool =
        new ArrayList<>(
            request.catalog().active().stream()
                .filter(p -> !excluded.contains(p.name().toLowerCase(Locale.ROOT)))
                .toList());
    var count = request.count();
    if (count < 0 || count > pool.size()) {
      throw new IllegalArgumentException(
          "cannot draft " + count + " from " + pool.size() + " active personalities");
    }
    pool.sort(comparing(Personality::id));
    var weights = request.returning().weights();
    var eligibleReturning = pool.stream().filter(p -> weights.containsKey(p.id())).toList();
    var returningTarget =
        Math.min(Math.min(request.returning().maxReturning(), count / 4), eligibleReturning.size());
    var picked =
        returningTarget > 0
            ? sampleReturning(eligibleReturning, weights, returningTarget, random)
            : List.<Personality>of();
    if (!picked.isEmpty()) {
      var pickedIds = picked.stream().map(Personality::id).collect(Collectors.toUnmodifiableSet());
      pool.removeIf(p -> pickedIds.contains(p.id()));
    }
    shuffle(pool, random);
    var result = new ArrayList<Personality>(count);
    result.addAll(picked);
    result.addAll(pool.subList(0, count - picked.size()));
    return List.copyOf(result);
  }

  private static List<Personality> sampleReturning(
      List<Personality> candidates,
      Map<String, Double> weights,
      int target,
      RandomGenerator random) {
    var remaining = new ArrayList<>(candidates);
    var picked = new ArrayList<Personality>(target);
    for (var pick = 0; pick < target; pick++) {
      var chosen = drawWeightedIndex(remaining, weights, random);
      picked.add(remaining.remove(chosen));
    }
    return picked;
  }

  private static int drawWeightedIndex(
      List<Personality> candidates, Map<String, Double> weights, RandomGenerator random) {
    var total = 0.0;
    for (var candidate : candidates) {
      total += requireWeight(weights, candidate.id());
    }
    var draw = random.nextDouble() * total;
    for (var i = 0; i < candidates.size(); i++) {
      draw -= requireWeight(weights, candidates.get(i).id());
      if (draw < 0) {
        return i;
      }
    }
    return candidates.size() - 1;
  }

  private static double requireWeight(Map<String, Double> weights, String id) {
    var weight = weights.get(id);
    if (weight == null) {
      throw new IllegalStateException("missing returning weight for " + id);
    }
    return weight;
  }

  private static void shuffle(List<Personality> pool, RandomGenerator random) {
    for (var i = pool.size() - 1; i > 0; i--) {
      var j = random.nextInt(i + 1);
      var swap = pool.get(i);
      pool.set(i, pool.get(j));
      pool.set(j, swap);
    }
  }
}
