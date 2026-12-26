package com.shepherdjerred.thestorm.messages.domain;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

/** Observed facts about a death. An absent fact never qualifies a template that needs it. */
public record DeathFacts(
    String damageType,
    Killer killer,
    String dimension,
    Optional<String> fallingBlock,
    Weapon weapon,
    boolean self,
    Optional<Sequence> sequence) {

  public enum Weapon {
    UNKNOWN,
    UNARMED,
    NAMED,
    OTHER
  }

  public enum Sequence {
    SHOT,
    HIT,
    KNOCKED
  }

  private static final Set<DeathCause> HAZARDS =
      EnumSet.of(
          DeathCause.FALL,
          DeathCause.LAVA,
          DeathCause.VOID,
          DeathCause.FIRE,
          DeathCause.HOT_FLOOR,
          DeathCause.DROWNING,
          DeathCause.STALAGMITE);
  static final Set<String> DIMENSIONS = Set.of("overworld", "nether", "end");
  static final Set<String> BLOCKS = Set.of("sand", "red_sand", "gravel", "anvil");

  public static boolean sequenceHazard(DeathCause cause) {
    return HAZARDS.contains(cause);
  }

  /** Pool keys from most to least specific. Every candidate can use the observed facts. */
  List<String> candidates() {
    var cause =
        DeathCause.fromDamageType(damageType)
            .orElseThrow(() -> new IllegalArgumentException("unknown damage type: " + damageType));
    var raw = damageType.substring("minecraft:".length());
    var keys = new ArrayList<String>();
    if (self) {
      keys.add("self." + raw);
    } else if (killer instanceof Killer.Player) {
      addPlayer(keys, raw);
      return keys;
    } else if (killer instanceof Killer.Npc) {
      if (cause.isAttack()) {
        keys.add("npc.any");
        return keys;
      }
    } else if (killer instanceof Killer.Mob(var type)) {
      keys.add("mob." + type + "." + raw);
      if (cause.isAttack()) {
        keys.add("mob." + type);
        keys.add("mob.any");
        return keys;
      }
    } else if (sequenceHazard(cause)) {
      sequence.ifPresent(event ->
          keys.add("sequence." + event.name().toLowerCase(Locale.ROOT) + "." + cause.key()));
    }
    if (cause == DeathCause.FALLING_BLOCK) {
      fallingBlock.ifPresent(block -> keys.add("block." + block));
    }
    keys.add("exact." + raw);
    keys.add("dimension." + dimension + "." + cause.key());
    keys.add("cause." + cause.key());
    return keys;
  }

  private void addPlayer(List<String> keys, String raw) {
    switch (weapon) {
      case NAMED -> keys.add("player.named_weapon");
      case UNARMED -> keys.add("player.unarmed");
      case UNKNOWN, OTHER -> {}
    }
    keys.add("player." + raw);
    if (weapon == Weapon.NAMED || weapon == Weapon.OTHER) {
      keys.add("player.weapon");
    }
    keys.add("player.any");
  }
}
