package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.block.data.BlockData;

/**
 * Places, tracks and restores temporary interactive blocks owned by a boss fight (Solar Obelisks,
 * Storm Conduits and Sculk Resonators). Original {@link BlockData} is always restored on shatter or
 * fight end.
 */
final class BossStructures {

  enum Kind {
    SOLAR_OBELISK(Material.OCHRE_FROGLIGHT, 3, Particle.FLAME),
    STORM_CONDUIT(Material.COPPER_BULB, 0, Particle.ELECTRIC_SPARK),
    SCULK_RESONATOR(Material.SCULK_SHRIEKER, 2, Particle.SCULK_SOUL);

    final Material material;
    final int hitsToBreak;
    final Particle particle;

    Kind(Material material, int hitsToBreak, Particle particle) {
      this.material = material;
      this.hitsToBreak = hitsToBreak;
      this.particle = particle;
    }
  }

  record HitResult(Kind kind, boolean broken, boolean allBroken) {}

  private static final class Placed {
    final Kind kind;
    final BlockPos pos;
    final BlockData previous;
    int hitsRemaining;

    Placed(Kind kind, BlockPos pos, BlockData previous) {
      this.kind = kind;
      this.pos = pos;
      this.previous = previous;
      this.hitsRemaining = kind.hitsToBreak;
    }
  }

  private final ArenaWorld arena;
  private final Map<BlockPos, Placed> active = new HashMap<>();

  BossStructures(ArenaWorld arena) {
    this.arena = arena;
  }

  static boolean isCleanupMaterial(Material material) {
    return material == Material.CREAKING_HEART
        || material == Material.OCHRE_FROGLIGHT
        || material == Material.COPPER_BULB
        || material == Material.SCULK_SHRIEKER;
  }

  boolean hasAny(Kind kind) {
    return active.values().stream().anyMatch(placed -> placed.kind == kind);
  }

  List<BlockPos> positions(Kind kind) {
    return active.values().stream()
        .filter(placed -> placed.kind == kind)
        .map(placed -> placed.pos)
        .toList();
  }

  /**
   * Replaces any existing structures of {@code kind} with {@code count} fresh ones at mob spawns.
   */
  void place(Kind kind, int count) {
    removeKind(kind);
    var totalSpawns = arena.definition().mobSpawns().size();
    var chosen = new ArrayList<BlockPos>();
    for (var attempt = 0; attempt < totalSpawns * 3 && chosen.size() < count; attempt++) {
      var candidate = arena.mobSpawnBlock(arena.randomMobSpawn());
      if (!active.containsKey(candidate) && !chosen.contains(candidate)) {
        chosen.add(candidate);
      }
    }
    for (var pos : chosen) {
      var block = arena.block(pos);
      var placed = new Placed(kind, pos, block.getBlockData());
      arena.setBlock(pos, kind.material);
      active.put(pos, placed);
      var loc = Places.location(arena.world(), pos.center()).add(0, 0.5, 0);
      arena.world().spawnParticle(kind.particle, loc, 14, 0.4, 0.5, 0.4, 0.03);
    }
  }

  /** Registers a punch/hit on {@code pos} if it belongs to a breakable boss structure. */
  Optional<HitResult> hit(BlockPos pos) {
    var placed = active.get(pos);
    if (placed == null || placed.kind.hitsToBreak <= 0) {
      return Optional.empty();
    }
    placed.hitsRemaining--;
    var loc = Places.location(arena.world(), pos.center()).add(0, 0.5, 0);
    if (placed.hitsRemaining > 0) {
      arena.world().playSound(loc, Sound.BLOCK_AMETHYST_BLOCK_CHIME, 1.0f, 1.4f);
      arena.world().spawnParticle(placed.kind.particle, loc, 10, 0.3, 0.3, 0.3, 0.02);
      return Optional.of(new HitResult(placed.kind, false, false));
    }
    restoreOne(placed);
    active.remove(pos);
    arena.world().playSound(loc, Sound.BLOCK_GLASS_BREAK, 1.0f, 0.8f);
    arena.world().spawnParticle(Particle.EXPLOSION, loc, 2, 0.2, 0.2, 0.2, 0);
    return Optional.of(new HitResult(placed.kind, true, !hasAny(placed.kind)));
  }

  /** Removes every structure of {@code kind} and restores original blocks. */
  void removeKind(Kind kind) {
    var matches = active.values().stream().filter(p -> p.kind == kind).toList();
    for (var placed : matches) {
      restoreOne(placed);
      active.remove(placed.pos);
    }
  }

  /** Finds and consumes any active conduit within {@code radius} blocks of {@code origin}. */
  boolean consumeNear(Kind kind, Location origin, double radius) {
    var sq = radius * radius;
    for (var placed : List.copyOf(active.values())) {
      if (placed.kind != kind) {
        continue;
      }
      var loc = Places.location(arena.world(), placed.pos.center());
      if (loc.getWorld().equals(origin.getWorld()) && loc.distanceSquared(origin) <= sq) {
        restoreOne(placed);
        active.remove(placed.pos);
        return true;
      }
    }
    return false;
  }

  /** Renders subtle particle pulses on active structures and tethers beams to the boss. */
  void pulse(Location bossLocation) {
    for (var placed : active.values()) {
      var loc = Places.location(arena.world(), placed.pos.center()).add(0, 0.6, 0);
      arena.world().spawnParticle(placed.kind.particle, loc, 6, 0.35, 0.35, 0.35, 0.02);
      if (placed.kind == Kind.SOLAR_OBELISK) {
        drawTether(loc, bossLocation.clone().add(0, 1.2, 0), Particle.END_ROD);
      }
    }
  }

  /** Draws a faint particle beam from {@code from} toward {@code to}. */
  void drawTether(Location from, Location to, Particle particle) {
    var delta = to.toVector().subtract(from.toVector());
    var dist = delta.length();
    if (dist < 0.5) {
      return;
    }
    var steps = Math.min(18, Math.max(4, (int) (dist / 1.5)));
    for (var i = 1; i < steps; i++) {
      var point = from.clone().add(delta.clone().multiply((double) i / steps));
      arena.world().spawnParticle(particle, point, 1, 0.05, 0.05, 0.05, 0);
    }
  }

  void clear() {
    for (var placed : List.copyOf(active.values())) {
      restoreOne(placed);
    }
    active.clear();
  }

  private void restoreOne(Placed placed) {
    arena.setBlock(placed.pos, placed.previous);
  }
}
