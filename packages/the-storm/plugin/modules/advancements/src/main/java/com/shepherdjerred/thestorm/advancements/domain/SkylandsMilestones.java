package com.shepherdjerred.thestorm.advancements.domain;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Which Skylands advancements a player has earned. Every place they reach is stored as one fact, so
 * a place counts once.
 */
public final class SkylandsMilestones {
  /** Helping to defeat both bosses that Skylands asks for. */
  public static final String ENTRY = "a_survival/skylands/entry";

  public static final String LANDMARK = "a_survival/skylands/landmark";
  public static final String LANDMARKS = "a_survival/skylands/landmarks";
  static final List<Integer> PLACES = List.of(10, 50, 150);

  /** The kinds of landmark, as the ids of their places start. */
  static final Set<String> KINDS =
      Set.of(
          "storm-spire",
          "inverted-keep",
          "sunken-library",
          "root-hollow",
          "sky-leviathan",
          "frozen-titan",
          "clockwork-observatory");

  private static final String FACT = "skylands:";

  private SkylandsMilestones() {}

  static String places(int count) {
    return "a_survival/skylands/places/" + count;
  }

  /** The fact that a player has been to the place {@code id}, such as {@code storm-spire-3}. */
  public static String fact(String id) {
    return FACT + id;
  }

  /** What the places among {@code facts} earn. */
  public static List<String> earned(Collection<String> facts) {
    var places =
        facts.stream()
            .filter(fact -> fact.startsWith(FACT))
            .map(fact -> fact.substring(FACT.length()))
            .collect(Collectors.toUnmodifiableSet());
    var kinds =
        places.stream()
            .map(SkylandsMilestones::kind)
            .filter(KINDS::contains)
            .collect(Collectors.toUnmodifiableSet());
    var earned = new ArrayList<String>();
    if (!kinds.isEmpty()) earned.add(LANDMARK);
    if (kinds.size() == KINDS.size()) earned.add(LANDMARKS);
    for (var count : PLACES) {
      if (places.size() >= count) earned.add(places(count));
    }
    return List.copyOf(earned);
  }

  /** The id of a place is its kind and a number. */
  private static String kind(String id) {
    return id.substring(0, Math.max(0, id.lastIndexOf('-')));
  }
}
