package com.shepherdjerred.thestorm.spells.domain.config;

import java.util.List;
import java.util.Map;

/**
 * Each spell's own numbers, under {@code settings:} in its entry. Ranges are in blocks, durations
 * in seconds (Dawn and Dusk: minutes), damage in half-hearts, velocities in blocks per tick.
 *
 * <p>Each {@link com.shepherdjerred.thestorm.spells.domain.SpellKind} names the record its entry
 * parses into. A record shared by several spells keeps one meaning for every field.
 */
public sealed interface SpellSettings {

  /**
   * Block names the spell places as temporary blocks, by field name. The adapter checks at enable
   * that each is a solid block without a block entity that does not change by itself.
   */
  default Map<String, String> placedBlocks() {
    return Map.of();
  }

  /** Block names the spell only looks for, by field name. The adapter checks each is a block. */
  default Map<String, List<String>> soughtBlocks() {
    return Map.of();
  }

  /** A spell with nothing to tune. */
  public record None() implements SpellSettings {}

  /** Recall: how far from the Mark to look for a safe spot. */
  public record Search(int searchRadius) implements SpellSettings {
    public Search {
      Checks.between("searchRadius", searchRadius, 0, 8);
    }
  }

  /** Haste: potion strength (0 = level I) and duration. */
  public record Buff(int durationSeconds, int amplifier) implements SpellSettings {
    public Buff {
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("amplifier", amplifier, 0, 4);
    }
  }

  /** A timed effect on the caster (Stealth). */
  public record Timed(int durationSeconds) implements SpellSettings {
    public Timed {
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
    }
  }

  /** Fire Nova: burns and hurts every creature around the caster. */
  public record Nova(double radius, double damage, int fireSeconds) implements SpellSettings {
    public Nova {
      Checks.between("radius", radius, 1, 16);
      Checks.between("damage", damage, 0, 40);
      Checks.between("fireSeconds", fireSeconds, 0, 30);
    }
  }

  /** Cripple: slows and weakens the creature in sight. */
  public record Afflict(double range, int durationSeconds, int amplifier) implements SpellSettings {
    public Afflict {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("amplifier", amplifier, 0, 4);
    }
  }

  /** A radius around the caster (Confusion, Roar, Dowse). */
  public record Radius(double radius) implements SpellSettings {
    public Radius {
      Checks.between("radius", radius, 1, 32);
    }
  }

  /** A timed effect on the creature in sight (Silence). */
  public record Targeted(double range, int durationSeconds) implements SpellSettings {
    public Targeted {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
    }
  }

  /** How far a spell reaches (Disarm, Shadowstep, Blink). */
  public record Range(double range) implements SpellSettings {
    public Range {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
    }
  }

  /** Phase: how far through a wall the caster may step. */
  public record Phase(int reach) implements SpellSettings {
    public Phase {
      Checks.between("reach", reach, 2, 16);
    }
  }

  /** Wall: a temporary wall where the caster looks. */
  public record Wall(double range, int width, int height, int durationSeconds, String material)
      implements SpellSettings {
    public Wall {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("width", width, 1, 9);
      Checks.between("height", height, 1, 6);
      Checks.between("durationSeconds", durationSeconds, 1, 120);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }

  /** Geyser: throws the creature in sight into the air. */
  public record Geyser(double range, double lift, double damage) implements SpellSettings {
    public Geyser {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("lift", lift, 0.1, 3);
      Checks.between("damage", damage, 0, 40);
    }
  }

  /** Farm: grows crops around the caster. */
  public record Farm(int radius, int stages) implements SpellSettings {
    public Farm {
      Checks.between("radius", radius, 1, 12);
      Checks.between("stages", stages, 1, 7);
    }
  }

  /** Force Push: shoves every creature around the caster away. */
  public record Push(double radius, double strength, double lift) implements SpellSettings {
    public Push {
      Checks.between("radius", radius, 1, 16);
      Checks.between("strength", strength, 0.1, 4);
      Checks.between("lift", lift, 0, 2);
    }
  }

  /** Divine: senses the nearest of {@code blocks} within {@code radius}. */
  public record Divine(int radius, List<String> blocks) implements SpellSettings {
    public Divine {
      Checks.between("radius", radius, 1, 24);
      if (blocks.isEmpty()) {
        throw new IllegalArgumentException("blocks must name at least one block");
      }
      blocks.forEach(block -> Checks.upperName("blocks", block));
      blocks = List.copyOf(blocks);
    }

    @Override
    public Map<String, List<String>> soughtBlocks() {
      return Map.of("blocks", blocks);
    }
  }

  /** Leap: a launch along the caster's heading. */
  public record Leap(double forward, double upward) implements SpellSettings {
    public Leap {
      Checks.between("forward", forward, 0, 4);
      Checks.between("upward", upward, 0, 3);
    }
  }

  /** Dawn and Dusk: the caster's sky shows {@code targetTime} for a while. */
  public record TimeShift(long targetTime, int durationMinutes) implements SpellSettings {
    public TimeShift {
      if (targetTime < 0 || targetTime >= 24_000) {
        throw new IllegalArgumentException("targetTime must be 0..23999: " + targetTime);
      }
      Checks.between("durationMinutes", durationMinutes, 1, 120);
    }
  }

  /** Freeze: freezes the creature in sight and ices still water around it. */
  public record Freeze(double range, int durationSeconds, int iceRadius, String iceMaterial)
      implements SpellSettings {
    public Freeze {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("iceRadius", iceRadius, 0, 6);
      Checks.upperName("iceMaterial", iceMaterial);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("iceMaterial", iceMaterial);
    }
  }

  /** Drain Life: hurts the creature in sight and heals the caster by part of it. */
  public record Drain(double range, double damage, double healRatio) implements SpellSettings {
    public Drain {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("damage", damage, 0.5, 40);
      Checks.between("healRatio", healRatio, 0, 1);
    }
  }

  /** Carpet: a brief cloud platform under the caster. */
  public record Carpet(int size, int durationSeconds, String material) implements SpellSettings {
    public Carpet {
      Checks.between("size", size, 1, 7);
      if (size % 2 == 0) {
        throw new IllegalArgumentException("size must be odd: " + size);
      }
      Checks.between("durationSeconds", durationSeconds, 1, 120);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }

  /** Entomb: seals the creature in sight in temporary blocks. */
  public record Entomb(double range, int durationSeconds, String material)
      implements SpellSettings {
    public Entomb {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 1, 30);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }

  /** Damage to every creature of a kind around the caster (Purge). */
  public record AreaDamage(double radius, double damage) implements SpellSettings {
    public AreaDamage {
      Checks.between("radius", radius, 1, 32);
      Checks.between("damage", damage, 0.5, 100);
    }
  }

  /** Storm Call: lightning where the caster looks; it only hurts under an open, rainy sky. */
  public record StormCall(double range, double radius, double damage, int fireSeconds)
      implements SpellSettings {
    public StormCall {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("radius", radius, 0.5, 6);
      Checks.between("damage", damage, 0, 40);
      Checks.between("fireSeconds", fireSeconds, 0, 30);
    }
  }

  /** Ward: a bubble hostile creatures are pushed out of. */
  public record Ward(double radius, int durationSeconds, double pushStrength)
      implements SpellSettings {
    public Ward {
      Checks.between("radius", radius, 1, 16);
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("pushStrength", pushStrength, 0.1, 3);
    }
  }

  /** Thunderclap: a shockwave around the caster. */
  public record Thunderclap(double radius, double damage, double knockback)
      implements SpellSettings {
    public Thunderclap {
      Checks.between("radius", radius, 1, 16);
      Checks.between("damage", damage, 0, 40);
      Checks.between("knockback", knockback, 0, 4);
    }
  }

  /** Chain Lightning: strikes the creature in sight and jumps to others. */
  public record Chain(double range, double jumpRange, int maxTargets, double damage, double falloff)
      implements SpellSettings {
    public Chain {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("jumpRange", jumpRange, 1, 16);
      Checks.between("maxTargets", maxTargets, 1, 12);
      Checks.between("damage", damage, 0.5, 40);
      Checks.between("falloff", falloff, 0.1, 1);
    }
  }
}
