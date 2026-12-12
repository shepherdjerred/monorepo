package com.shepherdjerred.thestorm.skills.app;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/** The {@link XpBoosts} the skills module provides, and the factors that apply to an award. */
public final class XpBoostRegistry implements XpBoosts {

  private static final Pattern NAME = Pattern.compile("[a-z0-9]+(?:[_-][a-z0-9]+)*");

  private record Boost(double factor, Predicate<Award> applies) {}

  private final Map<String, Boost> boosts = new ConcurrentHashMap<>();

  @Override
  public void register(String name, double factor, Predicate<Award> applies) {
    if (!NAME.matcher(name).matches()) {
      throw new IllegalArgumentException(
          "an XP boost name is lowercase words joined by - or _: \"" + name + "\"");
    }
    if (!(factor > 0.0 && factor <= MAX_FACTOR)) {
      throw new IllegalArgumentException(
          "XP boost " + name + " factor must be above 0 and at most " + MAX_FACTOR + ": " + factor);
    }
    if (boosts.putIfAbsent(name, new Boost(factor, applies)) != null) {
      throw new IllegalArgumentException("XP boost " + name + " is already registered");
    }
  }

  @Override
  public void unregister(String name) {
    boosts.remove(name);
  }

  /** Every boost that applies to {@code award}, by name, sorted by name. */
  public Map<String, Double> applying(Award award) {
    var applying = new LinkedHashMap<String, Double>();
    boosts.entrySet().stream()
        .sorted(Map.Entry.comparingByKey())
        .filter(entry -> entry.getValue().applies().test(award))
        .forEach(entry -> applying.put(entry.getKey(), entry.getValue().factor()));
    return applying;
  }
}
