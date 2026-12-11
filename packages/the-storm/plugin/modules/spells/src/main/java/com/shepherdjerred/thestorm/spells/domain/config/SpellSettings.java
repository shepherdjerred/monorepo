package com.shepherdjerred.thestorm.spells.domain.config;

import com.shepherdjerred.thestorm.spells.domain.temporary.PassableBlocks;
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

  // Spells batch 2

  /**
   * Non-solid block names the spell places as temporary blocks that may share a block with a
   * creature, by field name. Each must be on the {@link PassableBlocks} allowlist.
   */
  default Map<String, String> passableBlocks() {
    return Map.of();
  }

  /** Glimmer: a light follows the caster, relit every {@code step} blocks, each lasting a while. */
  public record Glimmer(int durationSeconds, int step, int lingerSeconds) implements SpellSettings {
    public Glimmer {
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("step", step, 1, 8);
      Checks.between("lingerSeconds", lingerSeconds, 1, 30);
    }
  }

  /** Snare: a temporary non-solid block at the feet of the creature in sight. */
  public record Snare(double range, int durationSeconds, String material) implements SpellSettings {
    public Snare {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 1, 30);
      Checks.passable("material", material);
    }

    @Override
    public Map<String, String> passableBlocks() {
      return Map.of("material", material);
    }
  }

  /** Pebble: a thrown stone that hurts and knocks back what it hits. */
  public record Pebble(double speed, double damage, double knockback) implements SpellSettings {
    public Pebble {
      Checks.between("speed", speed, 0.2, 4);
      Checks.between("damage", damage, 0, 40);
      Checks.between("knockback", knockback, 0, 3);
    }
  }

  /** Ember: a bolt of fire that hurts and burns what it hits. */
  public record Ember(double speed, double damage, int fireSeconds) implements SpellSettings {
    public Ember {
      Checks.between("speed", speed, 0.2, 4);
      Checks.between("damage", damage, 0, 40);
      Checks.between("fireSeconds", fireSeconds, 0, 30);
    }
  }

  /** Frostbolt: a bolt that hurts and slows what it hits and ices still water it skims. */
  public record Frostbolt(
      double speed,
      double damage,
      int slowSeconds,
      int slowAmplifier,
      int iceSeconds,
      String iceMaterial)
      implements SpellSettings {
    public Frostbolt {
      Checks.between("speed", speed, 0.2, 4);
      Checks.between("damage", damage, 0, 40);
      Checks.between("slowSeconds", slowSeconds, 1, 60);
      Checks.between("slowAmplifier", slowAmplifier, 0, 4);
      Checks.between("iceSeconds", iceSeconds, 1, 60);
      Checks.upperName("iceMaterial", iceMaterial);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("iceMaterial", iceMaterial);
    }
  }

  /** A timed potion for the caster and allies around them (Air Bubble, Rally). */
  public record Allied(double radius, int durationSeconds, int amplifier) implements SpellSettings {
    public Allied {
      Checks.between("radius", radius, 1, 32);
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("amplifier", amplifier, 0, 4);
    }
  }

  /** A timed hold over the hostile mobs around the caster (Lullaby, Fear). */
  public record Sway(double radius, int durationSeconds) implements SpellSettings {
    public Sway {
      Checks.between("radius", radius, 1, 32);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
    }
  }

  /** Quake: hurts every creature around the caster and bounces it into the air. */
  public record Quake(double radius, double damage, double lift) implements SpellSettings {
    public Quake {
      Checks.between("radius", radius, 1, 16);
      Checks.between("damage", damage, 0, 40);
      Checks.between("lift", lift, 0, 3);
    }
  }

  /** Pillar: a temporary column where the caster looks, launching what stands on it. */
  public record Pillar(
      double range, int height, int durationSeconds, double launch, String material)
      implements SpellSettings {
    public Pillar {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("height", height, 1, 8);
      Checks.between("durationSeconds", durationSeconds, 1, 120);
      Checks.between("launch", launch, 0, 3);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }

  /** Transfusion: gives health to the player in sight, never below {@code keep} for the caster. */
  public record Transfuse(double range, double amount, double keep) implements SpellSettings {
    public Transfuse {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("amount", amount, 1, 20);
      Checks.between("keep", keep, 1, 20);
    }
  }

  /** Dome: a temporary hollow ball around the caster. */
  public record Dome(int radius, int durationSeconds, String material) implements SpellSettings {
    public Dome {
      Checks.between("radius", radius, 2, 6);
      Checks.between("durationSeconds", durationSeconds, 1, 120);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }

  /** Stairway: temporary treads climbing ahead of the caster. */
  public record Stairway(int steps, int durationSeconds, String material) implements SpellSettings {
    public Stairway {
      Checks.between("steps", steps, 1, 16);
      Checks.between("durationSeconds", durationSeconds, 1, 120);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }

  /** Echo: back to where the caster stood {@code secondsBack} ago, or the nearest safe spot. */
  public record Echo(int secondsBack, int searchRadius) implements SpellSettings {
    public Echo {
      Checks.between("secondsBack", secondsBack, 1, Checks.MAX_ECHO_SECONDS);
      Checks.between("searchRadius", searchRadius, 0, 4);
    }
  }

  // Spells batch 3

  /** Thornskin: whatever hits the caster in melee takes {@code damage}, for a while. */
  public record Thorns(int durationSeconds, double damage) implements SpellSettings {
    public Thorns {
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("damage", damage, 0.5, 20);
    }
  }

  /**
   * Frostwalk and Emberwalk: for {@code durationSeconds}, still liquid within {@code radius} under
   * the caster's feet turns into {@code material} for {@code blockSeconds}.
   */
  public record Stride(int durationSeconds, int radius, int blockSeconds, String material)
      implements SpellSettings {
    public Stride {
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("radius", radius, 1, 4);
      Checks.between("blockSeconds", blockSeconds, 1, 60);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }

  /** Hex: the creature in sight takes {@code multiplier} times the damage for a while. */
  public record Hex(double range, int durationSeconds, double multiplier) implements SpellSettings {
    public Hex {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("multiplier", multiplier, 1.05, 3);
    }
  }

  /**
   * Mist: a fog around the caster for {@code durationSeconds}; everyone else inside is blinded for
   * {@code blindSeconds}.
   */
  public record Mist(double radius, int durationSeconds, int blindSeconds)
      implements SpellSettings {
    public Mist {
      Checks.between("radius", radius, 1, 16);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("blindSeconds", blindSeconds, 1, 30);
    }
  }

  /** Spores: a cloud where the caster looks that poisons the creatures inside. */
  public record Cloud(
      double range, double radius, int durationSeconds, int poisonSeconds, int amplifier)
      implements SpellSettings {
    public Cloud {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("radius", radius, 1, 8);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("poisonSeconds", poisonSeconds, 1, 30);
      Checks.between("amplifier", amplifier, 0, 4);
    }
  }

  /** Pixie: the caster shrinks to {@code scale} of their size for a while. */
  public record Shrink(int durationSeconds, double scale) implements SpellSettings {
    public Shrink {
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("scale", scale, 0.25, 0.9);
    }
  }

  /** Skyhook: a yank toward the block in sight at {@code strength} blocks per tick. */
  public record Grapple(double range, double strength) implements SpellSettings {
    public Grapple {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("strength", strength, 0.2, 4);
    }
  }

  /** Surge: a launch the way the caster looks at {@code strength} blocks per tick. */
  public record Launch(double strength) implements SpellSettings {
    public Launch {
      Checks.between("strength", strength, 0.2, 4);
    }
  }

  /**
   * Static Field: every second, a spark from the caster hits one hostile within {@code radius} for
   * {@code damage}, or {@code rainDamage} while rain falls on the caster.
   */
  public record StaticField(double radius, int durationSeconds, double damage, double rainDamage)
      implements SpellSettings {
    public StaticField {
      Checks.between("radius", radius, 1, 16);
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("damage", damage, 0.5, 20);
      Checks.between("rainDamage", rainDamage, 0.5, 20);
    }
  }

  /**
   * Hailstorm: after a telegraph, {@code waves} waves of hail, a second apart, hurt and slow every
   * creature within {@code radius} of where the caster looked.
   */
  public record Hail(double range, double radius, int waves, double damage, int slownessSeconds)
      implements SpellSettings {
    public Hail {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("radius", radius, 1, 10);
      Checks.between("waves", waves, 1, 10);
      Checks.between("damage", damage, 0.5, 20);
      Checks.between("slownessSeconds", slownessSeconds, 1, 30);
    }
  }

  /**
   * Whirlpool, Cyclone and Gravity Well: a zone where the caster looks that moves the creatures
   * inside at {@code strength} blocks per tick for {@code durationSeconds}.
   */
  public record Vortex(double range, double radius, int durationSeconds, double strength)
      implements SpellSettings {
    public Vortex {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("radius", radius, 1, 12);
      Checks.between("durationSeconds", durationSeconds, 1, 30);
      Checks.between("strength", strength, 0.05, 2);
    }
  }

  /**
   * Thunderstep: a blink of up to {@code range} with a thunderclap at both ends hurting and
   * throwing back every creature within {@code radius}.
   */
  public record Thunderstep(double range, double radius, double damage, double knockback)
      implements SpellSettings {
    public Thunderstep {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("radius", radius, 1, 8);
      Checks.between("damage", damage, 0, 20);
      Checks.between("knockback", knockback, 0, 3);
    }
  }

  /**
   * Flame Wreath: for {@code durationSeconds}, the caster's melee hits and whoever hits them in
   * melee burn for {@code fireSeconds}.
   */
  public record Wreath(int durationSeconds, int fireSeconds) implements SpellSettings {
    public Wreath {
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("fireSeconds", fireSeconds, 1, 15);
    }
  }

  /** Cauterize: burns out poison, wither and hunger, heals {@code heal}, and burns the caster. */
  public record Cauterize(double heal, int fireSeconds) implements SpellSettings {
    public Cauterize {
      Checks.between("heal", heal, 0.5, 20);
      Checks.between("fireSeconds", fireSeconds, 1, 10);
    }
  }

  /**
   * Displace: sends the creature in sight to a safe spot {@code minDistance} to {@code maxDistance}
   * blocks away.
   */
  public record Displace(double range, int minDistance, int maxDistance) implements SpellSettings {
    public Displace {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("minDistance", minDistance, 2, 32);
      Checks.between("maxDistance", maxDistance, minDistance, 32);
    }
  }

  /** Bulwark: a curved temporary rampart where the caster looks. */
  public record Rampart(double range, int width, int height, int durationSeconds, String material)
      implements SpellSettings {
    public Rampart {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("width", width, 3, 11);
      if (width % 2 == 0) {
        throw new IllegalArgumentException("width must be odd: " + width);
      }
      Checks.between("height", height, 1, 6);
      Checks.between("durationSeconds", durationSeconds, 1, 120);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }

  // Spells batch 4

  /**
   * Mirror Image: {@code copies} decoys of the caster scatter at {@code scatter} blocks per tick
   * and last {@code durationSeconds}, drawing monsters within {@code lureRadius}, while the caster
   * is invisible for {@code invisibleSeconds}.
   */
  public record Decoys(
      int copies, int durationSeconds, int invisibleSeconds, double scatter, double lureRadius)
      implements SpellSettings {
    public Decoys {
      Checks.between("copies", copies, 1, 5);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("invisibleSeconds", invisibleSeconds, 1, 30);
      Checks.between("scatter", scatter, 0, 2);
      Checks.between("lureRadius", lureRadius, 1, 32);
    }
  }

  /**
   * Barkskin: Resistance at {@code resistance} (0 = level I), {@code knockbackResistance} (1 = none
   * taken) and Slowness at {@code slowness}, for {@code durationSeconds}.
   */
  public record Bark(int durationSeconds, int resistance, double knockbackResistance, int slowness)
      implements SpellSettings {
    public Bark {
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("resistance", resistance, 0, 4);
      Checks.between("knockbackResistance", knockbackResistance, 0, 1);
      Checks.between("slowness", slowness, 0, 4);
    }
  }

  /**
   * Sentinel: a turret on the block in sight that, every second for {@code durationSeconds}, hits
   * the nearest hostile monster it can see within {@code reach} for {@code damage}.
   */
  public record Turret(double range, double reach, int durationSeconds, double damage)
      implements SpellSettings {
    public Turret {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("reach", reach, 1, 16);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("damage", damage, 0.5, 20);
    }
  }

  /** Swarm: {@code bees} bees attack the creature in sight for {@code durationSeconds}. */
  public record Swarm(double range, int bees, int durationSeconds) implements SpellSettings {
    public Swarm {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("bees", bees, 1, 5);
      Checks.between("durationSeconds", durationSeconds, 1, 30);
    }
  }

  /**
   * Banish: the hostile monster in sight lands on a safe spot {@code minDistance} to {@code
   * maxDistance} blocks away.
   */
  public record Banish(double range, int minDistance, int maxDistance) implements SpellSettings {
    public Banish {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("minDistance", minDistance, 16, 160);
      Checks.between("maxDistance", maxDistance, minDistance, 160);
    }
  }

  /**
   * Overcharge: for {@code durationSeconds}, the caster's next melee hit arcs to {@code arcs} more
   * hostile monsters, each jump at most {@code jumpRange}, each taking {@code damage}.
   */
  public record Overcharge(int durationSeconds, int arcs, double damage, double jumpRange)
      implements SpellSettings {
    public Overcharge {
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("arcs", arcs, 1, 8);
      Checks.between("damage", damage, 0.5, 20);
      Checks.between("jumpRange", jumpRange, 1, 12);
    }
  }

  /**
   * Shatter: {@code damage} to the creature in sight, times {@code frozenMultiplier} when it is
   * frozen or chilled.
   */
  public record Shatter(double range, double damage, double frozenMultiplier)
      implements SpellSettings {
    public Shatter {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("damage", damage, 0.5, 40);
      Checks.between("frozenMultiplier", frozenMultiplier, 1, 4);
    }
  }

  /**
   * Astral Projection: the caster's spirit floats for {@code durationSeconds} up to {@code tether}
   * blocks from their body.
   */
  public record Astral(int durationSeconds, double tether) implements SpellSettings {
    public Astral {
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("tether", tether, 4, 64);
    }
  }

  /**
   * Rift: a two-way rift between the caster and their Mark for {@code durationSeconds}; whoever
   * steps within {@code radius} of one end crosses to a safe spot within {@code searchRadius} of
   * the other.
   */
  public record Rift(int durationSeconds, double radius, int searchRadius)
      implements SpellSettings {
    public Rift {
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("radius", radius, 0.5, 3);
      Checks.between("searchRadius", searchRadius, 0, 8);
    }
  }

  /**
   * Glacier: a wall of {@code material} {@code width} wide and {@code height} tall grinds {@code
   * length} blocks forward; each slice stands {@code blockSeconds} and freezes what it passes for
   * {@code freezeSeconds}.
   */
  public record Glacier(
      int length, int width, int height, int blockSeconds, int freezeSeconds, String material)
      implements SpellSettings {
    public Glacier {
      Checks.between("length", length, 2, 24);
      Checks.between("width", width, 1, 9);
      Checks.between("height", height, 1, 4);
      Checks.between("blockSeconds", blockSeconds, 1, 30);
      Checks.between("freezeSeconds", freezeSeconds, 1, 30);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }

  /**
   * Storm Shield: Absorption at {@code amplifier} for {@code durationSeconds}; when it breaks,
   * lightning hits every hostile monster within {@code radius} for {@code damage}.
   */
  public record StormShield(int durationSeconds, int amplifier, double radius, double damage)
      implements SpellSettings {
    public StormShield {
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("amplifier", amplifier, 0, 4);
      Checks.between("radius", radius, 1, 12);
      Checks.between("damage", damage, 0.5, 20);
    }
  }

  /**
   * Whirlwind: for {@code durationSeconds}, every half second {@code damage} to each creature
   * within {@code radius} that is not an ally, and Speed at {@code speedAmplifier}.
   */
  public record Whirlwind(double radius, int durationSeconds, double damage, int speedAmplifier)
      implements SpellSettings {
    public Whirlwind {
      Checks.between("radius", radius, 1, 8);
      Checks.between("durationSeconds", durationSeconds, 1, 15);
      Checks.between("damage", damage, 0.5, 20);
      Checks.between("speedAmplifier", speedAmplifier, 0, 4);
    }
  }

  /**
   * Vortex: a tornado {@code radius} wide travels the way the caster looks at {@code speed} blocks
   * a second for {@code durationSeconds}, throwing creatures up at {@code lift} blocks per tick.
   */
  public record Tornado(double radius, int durationSeconds, double speed, double lift)
      implements SpellSettings {
    public Tornado {
      Checks.between("radius", radius, 1, 6);
      Checks.between("durationSeconds", durationSeconds, 1, 20);
      Checks.between("speed", speed, 0.5, 8);
      Checks.between("lift", lift, 0.2, 3);
    }
  }

  /**
   * Soul Link: for {@code durationSeconds}, {@code share} of the damage the caster takes passes to
   * the creature in sight, while it stays within {@code tether} blocks.
   */
  public record SoulLink(double range, int durationSeconds, double share, double tether)
      implements SpellSettings {
    public SoulLink {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("share", share, 0.05, 1);
      Checks.between("tether", tether, 4, 64);
    }
  }

  /**
   * Plague: Wither at {@code amplifier} on the creature in sight for {@code durationSeconds}; each
   * time it ticks it jumps from every host to a creature within {@code spreadRadius}, up to {@code
   * maxHosts} hosts.
   */
  public record Plague(
      double range, int durationSeconds, double spreadRadius, int maxHosts, int amplifier)
      implements SpellSettings {
    public Plague {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 2, 60);
      Checks.between("spreadRadius", spreadRadius, 1, 8);
      Checks.between("maxHosts", maxHosts, 1, 12);
      Checks.between("amplifier", amplifier, 0, 2);
    }
  }

  /**
   * Earthguard: an iron golem guards the caster for {@code durationSeconds}, fighting hostile
   * monsters within {@code guardRadius} of them.
   */
  public record Guardian(int durationSeconds, double guardRadius) implements SpellSettings {
    public Guardian {
      Checks.between("durationSeconds", durationSeconds, 1, 300);
      Checks.between("guardRadius", guardRadius, 4, 24);
    }
  }

  /** Skyfall: {@code flightSeconds} of flight, then a slow fall for up to {@code glideSeconds}. */
  public record Skyfall(int flightSeconds, int glideSeconds) implements SpellSettings {
    public Skyfall {
      Checks.between("flightSeconds", flightSeconds, 1, 60);
      Checks.between("glideSeconds", glideSeconds, 1, 60);
    }
  }

  // Spells batch 5

  /**
   * Leaf block names the spell places as temporary foliage, by field name. The adapter checks each
   * is a leaf block; it is placed persistent, so it never decays (Yggdrasil's canopy).
   */
  default Map<String, String> foliageBlocks() {
    return Map.of();
  }

  /**
   * Tether: the creature in sight is chained where it stands for {@code durationSeconds}; past
   * {@code leash} blocks it is yanked back at up to {@code strength} blocks per tick.
   */
  public record Tether(double range, int durationSeconds, double leash, double strength)
      implements SpellSettings {
    public Tether {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 1, 30);
      Checks.between("leash", leash, 1, 16);
      Checks.between("strength", strength, 0.1, 2);
    }
  }

  /**
   * Phoenix: for {@code durationSeconds}, the next hit that would kill the caster leaves them at
   * {@code health} instead, burning for {@code fireSeconds} with fire resistance for {@code
   * fireResistanceSeconds}.
   */
  public record Phoenix(
      int durationSeconds, double health, int fireSeconds, int fireResistanceSeconds)
      implements SpellSettings {
    public Phoenix {
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("health", health, 1, 20);
      Checks.between("fireSeconds", fireSeconds, 0, 15);
      Checks.between("fireResistanceSeconds", fireResistanceSeconds, 1, 60);
    }
  }

  /**
   * Tempest: a storm follows the caster for {@code durationSeconds}; every {@code everySeconds}
   * lightning hits a hostile within {@code radius} for {@code damage}.
   */
  public record Tempest(double radius, int durationSeconds, int everySeconds, double damage)
      implements SpellSettings {
    public Tempest {
      Checks.between("radius", radius, 1, 16);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("everySeconds", everySeconds, 1, 10);
      Checks.between("damage", damage, 0.5, 20);
    }
  }

  /**
   * Eye of the Storm: for {@code durationSeconds}, allies within {@code radius} of where it was
   * cast regenerate and resist damage at {@code amplifier}, while the gale hurts every other
   * creature inside for {@code damage} and throws it outward at {@code push} blocks per tick.
   */
  public record Eye(double radius, int durationSeconds, int amplifier, double damage, double push)
      implements SpellSettings {
    public Eye {
      Checks.between("radius", radius, 2, 16);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("amplifier", amplifier, 0, 2);
      Checks.between("damage", damage, 0, 10);
      Checks.between("push", push, 0.1, 3);
    }
  }

  /**
   * Singularity: a point where the caster looks pulls in everything within {@code radius} at {@code
   * pull} blocks per tick for {@code durationSeconds}, crushing for up to {@code crush} a second
   * near its centre, then implodes for up to {@code implosion} and throws everything out at {@code
   * shockwave} blocks per tick.
   */
  public record Singularity(
      double range,
      double radius,
      int durationSeconds,
      double pull,
      double crush,
      double implosion,
      double shockwave)
      implements SpellSettings {
    public Singularity {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("radius", radius, 2, 16);
      Checks.between("durationSeconds", durationSeconds, 1, 15);
      Checks.between("pull", pull, 0.05, 1);
      Checks.between("crush", crush, 0, 10);
      Checks.between("implosion", implosion, 0, 30);
      Checks.between("shockwave", shockwave, 0, 3);
    }
  }

  /**
   * Starfall: {@code stars} stars fall one after another on random creatures the caster may harm
   * within {@code radius} of where they look, each dealing {@code damage}.
   */
  public record Starfall(double range, double radius, int stars, double damage)
      implements SpellSettings {
    public Starfall {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("radius", radius, 2, 16);
      Checks.between("stars", stars, 1, 24);
      Checks.between("damage", damage, 0.5, 20);
    }
  }

  /**
   * Colossus: for {@code durationSeconds} the caster grows to {@code scale} times their size,
   * reaches {@code reach} blocks further, hits for {@code damage} more and moves {@code slowdown}
   * (a fraction) slower.
   */
  public record Colossus(
      int durationSeconds, double scale, double reach, double damage, double slowdown)
      implements SpellSettings {
    public Colossus {
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("scale", scale, 1.1, 3);
      Checks.between("reach", reach, 0, 6);
      Checks.between("damage", damage, 0, 20);
      Checks.between("slowdown", slowdown, 0, 0.8);
    }
  }

  /**
   * Maelstrom: water near where the caster looks spins for {@code durationSeconds}, dragging every
   * swimmer within {@code radius} around, in and under at {@code strength} blocks per tick, and
   * each second hurting it for {@code damage} and draining {@code airTicks} of its air.
   */
  public record Maelstrom(
      double range,
      double radius,
      int durationSeconds,
      double strength,
      double damage,
      int airTicks)
      implements SpellSettings {
    public Maelstrom {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("radius", radius, 2, 16);
      Checks.between("durationSeconds", durationSeconds, 1, 30);
      Checks.between("strength", strength, 0.05, 2);
      Checks.between("damage", damage, 0, 10);
      Checks.between("airTicks", airTicks, 0, 300);
    }
  }

  /**
   * Aegis: the caster and allies within {@code radius} take no damage for {@code durationSeconds};
   * the caster is slowed at {@code slownessAmplifier} meanwhile.
   */
  public record Aegis(double radius, int durationSeconds, int slownessAmplifier)
      implements SpellSettings {
    public Aegis {
      Checks.between("radius", radius, 1, 16);
      Checks.between("durationSeconds", durationSeconds, 1, 30);
      Checks.between("slownessAmplifier", slownessAmplifier, 0, 4);
    }
  }

  /**
   * Inferno: a ring of temporary {@code material} at {@code radius} around the caster for {@code
   * durationSeconds}; every creature crossing it burns for {@code fireSeconds}.
   */
  public record Inferno(int radius, int durationSeconds, int fireSeconds, String material)
      implements SpellSettings {
    public Inferno {
      Checks.between("radius", radius, 2, 12);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("fireSeconds", fireSeconds, 1, 15);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }

  /**
   * Avalanche: a wall of snow rolls {@code range} blocks out in front of the caster; each creature
   * it buries takes {@code damage}, is slowed at {@code amplifier} for {@code slownessSeconds},
   * freezes for {@code freezeSeconds} and is trapped in temporary {@code material} for {@code
   * trapSeconds}.
   */
  public record Avalanche(
      double range,
      double damage,
      int slownessSeconds,
      int amplifier,
      int freezeSeconds,
      int trapSeconds,
      String material)
      implements SpellSettings {
    public Avalanche {
      Checks.between("range", range, 2, 24);
      Checks.between("damage", damage, 0, 20);
      Checks.between("slownessSeconds", slownessSeconds, 1, 30);
      Checks.between("amplifier", amplifier, 0, 4);
      Checks.between("freezeSeconds", freezeSeconds, 0, 30);
      Checks.between("trapSeconds", trapSeconds, 1, 30);
      Checks.passable("material", material);
    }

    @Override
    public Map<String, String> passableBlocks() {
      return Map.of("material", material);
    }
  }

  /**
   * Yggdrasil: a temporary tree of {@code log} and never-decaying {@code leaves} grows on the block
   * in sight for {@code durationSeconds}, its trunk {@code trunkHeight} tall under a canopy of
   * {@code canopyRadius}. Each second, allies within {@code shadeRadius} of its trunk regenerate at
   * {@code amplifier} and other creatures there are rooted for {@code rootSeconds}.
   */
  public record Yggdrasil(
      double range,
      int durationSeconds,
      int trunkHeight,
      int canopyRadius,
      double shadeRadius,
      int amplifier,
      int rootSeconds,
      String log,
      String leaves)
      implements SpellSettings {
    public Yggdrasil {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("trunkHeight", trunkHeight, 3, 10);
      Checks.between("canopyRadius", canopyRadius, 1, 4);
      Checks.between("shadeRadius", shadeRadius, 1, 12);
      Checks.between("amplifier", amplifier, 0, 2);
      Checks.between("rootSeconds", rootSeconds, 1, 10);
      Checks.upperName("log", log);
      Checks.leaves("leaves", leaves);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("log", log);
    }

    @Override
    public Map<String, String> foliageBlocks() {
      return Map.of("leaves", leaves);
    }
  }

  /**
   * Wyrmfire: a cloud of dragon's breath {@code radius} wide fills the space in front of the
   * caster, out to {@code range}, for {@code durationSeconds}, hurting every creature inside for
   * {@code damage} a second.
   */
  public record Wyrmfire(double range, double radius, int durationSeconds, double damage)
      implements SpellSettings {
    public Wyrmfire {
      Checks.between("range", range, 2, 16);
      Checks.between("radius", radius, 1, 8);
      Checks.between("durationSeconds", durationSeconds, 1, 30);
      Checks.between("damage", damage, 0.5, 20);
    }
  }

  /**
   * Exodus: the caster and every ally within {@code radius} go to the caster's Mark, each landing
   * on a safe spot within {@code searchRadius} of it.
   */
  public record Exodus(double radius, int searchRadius) implements SpellSettings {
    public Exodus {
      Checks.between("radius", radius, 1, 16);
      Checks.between("searchRadius", searchRadius, 0, 8);
    }
  }

  /**
   * Death Mark: the creature in sight is marked for {@code durationSeconds}; then {@code share} of
   * the damage it took meanwhile, at most {@code maxBurst}, lands on it again.
   */
  public record DeathMark(double range, int durationSeconds, double share, double maxBurst)
      implements SpellSettings {
    public DeathMark {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("durationSeconds", durationSeconds, 1, 30);
      Checks.between("share", share, 0.05, 1);
      Checks.between("maxBurst", maxBurst, 1, 60);
    }
  }

  /**
   * Stormlord: for {@code durationSeconds} the caster has speed at {@code speedAmplifier}, falls
   * slowly, walks under their own rain, and each of their melee hits calls lightning for {@code
   * boltDamage}; Storm Call is ready again at once.
   */
  public record Stormlord(int durationSeconds, int speedAmplifier, double boltDamage)
      implements SpellSettings {
    public Stormlord {
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("speedAmplifier", speedAmplifier, 0, 3);
      Checks.between("boltDamage", boltDamage, 0.5, 20);
    }
  }

  /**
   * Meteor: a ring marks where the caster looks; {@code telegraphSeconds} later a meteor lands
   * there, dealing up to {@code damage} (less further out, to nothing past {@code radius}) and
   * burning for {@code fireSeconds}.
   */
  public record Meteor(
      double range, double radius, double damage, int fireSeconds, int telegraphSeconds)
      implements SpellSettings {
    public Meteor {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("radius", radius, 1, 10);
      Checks.between("damage", damage, 0.5, 30);
      Checks.between("fireSeconds", fireSeconds, 0, 15);
      Checks.between("telegraphSeconds", telegraphSeconds, 1, 5);
    }
  }

  /**
   * Seismic Wave: {@code waves} shockwaves roll out from the caster to {@code radius}, each hurting
   * the creatures it crosses for {@code damage} and throwing them up at {@code lift} and out at
   * {@code push} blocks per tick.
   */
  public record Seismic(double radius, int waves, double damage, double lift, double push)
      implements SpellSettings {
    public Seismic {
      Checks.between("radius", radius, 2, 16);
      Checks.between("waves", waves, 1, 6);
      Checks.between("damage", damage, 0, 20);
      Checks.between("lift", lift, 0, 2);
      Checks.between("push", push, 0, 3);
    }
  }

  // Spells batch 1

  /** Spark: range and damage before the rain bonus. */
  public record Spark(double range, double damage) implements SpellSettings {
    public Spark {
      Checks.between("range", range, 1, Checks.MAX_RANGE);
      Checks.between("damage", damage, 0.5, 20);
    }
  }

  /** The length, life and material of a temporary pillar or walkway. */
  public record TemporaryRun(int length, int durationSeconds, String material)
      implements SpellSettings {
    public TemporaryRun {
      Checks.between("length", length, 1, 16);
      Checks.between("durationSeconds", durationSeconds, 1, 120);
      Checks.upperName("material", material);
    }

    @Override
    public Map<String, String> placedBlocks() {
      return Map.of("material", material);
    }
  }
}
