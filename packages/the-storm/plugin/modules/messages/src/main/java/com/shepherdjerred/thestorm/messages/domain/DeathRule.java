package com.shepherdjerred.thestorm.messages.domain;

import java.util.Locale;
import java.util.Set;

/** Validates the finite rule vocabulary shared by the YAML catalogs and Paper facts. */
final class DeathRule {
  private static final Set<Placeholder> VICTIM = Set.of(Placeholder.PLAYER);
  private static final Set<Placeholder> ATTACK = Set.of(Placeholder.PLAYER, Placeholder.KILLER);
  private static final Set<Placeholder> WEAPON =
      Set.of(Placeholder.PLAYER, Placeholder.KILLER, Placeholder.WEAPON);

  private DeathRule() {}

  static Set<Placeholder> allowed(String key) {
    var fields = key.split("\\.", -1);
    if (fields.length < 2 || fields.length > 3) {
      throw unknown(key);
    }
    return fields.length == 2 ? pair(fields[0], fields[1], key) : triple(fields, key);
  }

  private static Set<Placeholder> pair(String family, String value, String key) {
    return switch (family) {
      case "cause" -> require(DeathCause.fromKey(value).isPresent(), VICTIM, key);
      case "exact", "self" -> require(damage(value), VICTIM, key);
      case "block" -> require(DeathFacts.BLOCKS.contains(value), VICTIM, key);
      case "mob" -> require(entity(value), ATTACK, key);
      case "npc" -> require("any".equals(value), ATTACK, key);
      case "player" ->
          switch (value) {
            case "named_weapon", "weapon" -> WEAPON;
            case "any", "unarmed" -> ATTACK;
            default -> require(damage(value), ATTACK, key);
          };
      default -> throw unknown(key);
    };
  }

  private static Set<Placeholder> triple(String[] fields, String key) {
    return switch (fields[0]) {
      case "mob" ->
          require(entity(fields[1]) && !"any".equals(fields[1]) && damage(fields[2]), ATTACK, key);
      case "dimension" ->
          require(
              DeathFacts.DIMENSIONS.contains(fields[1])
                  && DeathCause.fromKey(fields[2]).isPresent(),
              VICTIM,
              key);
      case "sequence" ->
          require(
              sequence(fields[1])
                  && DeathCause.fromKey(fields[2]).filter(DeathFacts::sequenceHazard).isPresent(),
              ATTACK,
              key);
      default -> throw unknown(key);
    };
  }

  private static boolean sequence(String value) {
    for (var sequence : DeathFacts.Sequence.values()) {
      if (sequence.name().toLowerCase(Locale.ROOT).equals(value)) {
        return true;
      }
    }
    return false;
  }

  private static boolean damage(String key) {
    return DeathCause.fromDamageType("minecraft:" + key).isPresent();
  }

  private static boolean entity(String key) {
    return key.matches("[a-z][a-z0-9_]*");
  }

  private static Set<Placeholder> require(boolean valid, Set<Placeholder> allowed, String key) {
    if (!valid) {
      throw unknown(key);
    }
    return allowed;
  }

  private static IllegalArgumentException unknown(String key) {
    return new IllegalArgumentException("unknown death pool: " + key);
  }
}
