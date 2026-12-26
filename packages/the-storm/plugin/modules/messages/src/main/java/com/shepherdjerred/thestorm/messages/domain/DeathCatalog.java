package com.shepherdjerred.thestorm.messages.domain;

import static java.util.Objects.requireNonNull;
import static java.util.stream.Collectors.toUnmodifiableSet;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.random.RandomGenerator;

/** The validated pool index used for every survival death. */
public record DeathCatalog(Map<String, DeathTones> pools) {

  public DeathCatalog {
    pools = Map.copyOf(pools);
    var missing = new HashSet<>(Set.of("mob.any", "npc.any", "player.any"));
    Arrays.stream(DeathCause.values()).forEach(cause -> missing.add("cause." + cause.key()));
    missing.removeAll(pools.keySet());
    if (!missing.isEmpty()) {
      throw new IllegalArgumentException(
          "missing death pools: " + missing.stream().sorted().toList());
    }
    pools.forEach((key, tones) -> {
      var allowed = DeathRule.allowed(key);
      tones.pools().forEach(pool -> pool.requireOnly(allowed, key));
    });
  }

  /** Entity type names that the adapter must verify against the running registry. */
  public Set<String> mobTypes() {
    return pools.keySet().stream()
        .filter(key -> key.startsWith("mob.") && !"mob.any".equals(key))
        .map(key -> key.split("\\.", 3)[1])
        .collect(toUnmodifiableSet());
  }

  /** First matching pool in specificity order. The mandatory general pools cover every death. */
  String keyFor(DeathFacts facts) {
    return facts.candidates().stream().filter(pools::containsKey).findFirst().orElseThrow();
  }

  /** Draw the tone independently of the number of lines written for that voice. */
  public Template pick(DeathFacts facts, RandomGenerator random) {
    var tone = DeathTones.Tone.draw(random);
    return requireNonNull(pools.get(keyFor(facts))).pool(tone).pick(random);
  }
}
