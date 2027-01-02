package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.function.Predicate;
import java.util.stream.DoubleStream;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.block.Block;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.LivingEntity;

/**
 * Turrets: dispensers that shoot the nearest enemy they can see. They go when they are broken or
 * blown up, when they run out of arrows and when the enemy takes the chunk they stand in.
 */
final class Turrets {

  private static final float ARROW_SPEED = 2.5F;
  private static final float SPREAD = 2;
  private static final double MUZZLE = 1;

  private static final class Turret {
    private final Block block;
    private final Side side;
    private int shots;
    private double wait;

    private Turret(Block block, Side side, int shots) {
      this.block = block;
      this.side = side;
      this.shots = shots;
    }

    private Location muzzle() {
      return block.getLocation().add(0.5, 0.6, 0.5);
    }
  }

  private final WarConfig.Turret rules;
  private final Ranks ranks;
  private final Tags tags;
  private final Predicate<Block> ground;
  private final List<Turret> turrets = new ArrayList<>();

  /**
   * @param ground where they may stand: only what a war may change is put back after it
   */
  Turrets(WarConfig.Turret rules, Ranks ranks, Tags tags, Predicate<Block> ground) {
    this.rules = rules;
    this.ranks = ranks;
    this.tags = tags;
    this.ground = ground;
  }

  /** Puts a turret at {@code block}; false when something is in the way or it is off the ground. */
  boolean place(Side side, Block block) {
    if (!allows(block) || !block.isReplaceable() || block.isLiquid()) return false;
    var mine = turrets.stream().filter(turret -> turret.side == side).toList();
    if (mine.size() >= rules.fielded().perSide()) remove(mine.getFirst());
    block.setType(Material.DISPENSER);
    block.getWorld().playSound(block.getLocation(), Sound.BLOCK_ANVIL_LAND, 0.6F, 1.4F);
    turrets.add(new Turret(block, side, rules.shots()));
    return true;
  }

  /** Whether {@code block} is on ground where turrets may stand. */
  boolean allows(Block block) {
    return ground.test(block);
  }

  boolean is(Block block) {
    return turrets.stream().anyMatch(turret -> turret.block.equals(block));
  }

  /** Whether {@code side} may have another without losing one. */
  boolean room(Side side) {
    return count(side) < rules.fielded().perSide();
  }

  /** Whether a turret of {@code side} stands within {@code range} of {@code from}. */
  boolean near(Side side, Location from, double range) {
    return distances(side, from).anyMatch(distance -> distance <= range);
  }

  /** How far each of {@code side}'s turrets is from {@code from}. */
  DoubleStream distances(Side side, Location from) {
    return turrets.stream()
        .filter(turret -> turret.side == side)
        .mapToDouble(turret -> turret.muzzle().distance(from));
  }

  /** The ground in {@code tile} went to {@code side}, and the other's turrets there with it. */
  void taken(Tile tile, Side side) {
    for (var turret : List.copyOf(turrets)) {
      if (turret.side != side && Tile.at(turret.block.getX(), turret.block.getZ()).equals(tile))
        remove(turret);
    }
  }

  private void remove(Turret turret) {
    turrets.remove(turret);
    if (turret.block.getType() != Material.DISPENSER) return;
    turret.block.setType(Material.AIR);
    turret
        .block
        .getWorld()
        .spawnParticle(Particle.LARGE_SMOKE, turret.muzzle(), 12, 0.3, 0.3, 0.3, 0);
  }

  void step(double seconds) {
    for (var turret : List.copyOf(turrets)) {
      if (turret.block.getType() != Material.DISPENSER) {
        turrets.remove(turret);
        continue;
      }
      turret.wait -= seconds;
      if (turret.wait > 0) continue;
      turret.wait = rules.everySeconds();
      mark(turret);
      ranks.of(turret.side.other()).stream()
          .filter(foe -> sees(turret, foe))
          .min(
              Comparator.comparingDouble(foe -> foe.getLocation().distanceSquared(turret.muzzle())))
          .ifPresent(foe -> shoot(turret, foe));
    }
  }

  private static void mark(Turret turret) {
    var dust = new Particle.DustOptions(Tags.color(turret.side), 1.5F);
    var top = turret.muzzle().add(0, 0.7, 0);
    turret.block.getWorld().spawnParticle(Particle.DUST, top, 6, 0.2, 0.1, 0.2, 0, dust);
  }

  private boolean sees(Turret turret, LivingEntity foe) {
    var aim = foe.getEyeLocation().subtract(turret.muzzle()).toVector();
    var distance = aim.length();
    if (distance > rules.range() || distance < MUZZLE) return false;
    var from = turret.muzzle().add(aim.normalize().multiply(MUZZLE));
    return turret
            .block
            .getWorld()
            .rayTraceBlocks(from, aim, distance - MUZZLE, FluidCollisionMode.NEVER, true)
        == null;
  }

  private void shoot(Turret turret, LivingEntity foe) {
    var aim = foe.getEyeLocation().subtract(0, 0.3, 0).subtract(turret.muzzle()).toVector();
    // Arrows drop a little on the way.
    aim.setY(aim.getY() + aim.lengthSquared() * 0.004);
    aim.normalize();
    var from = turret.muzzle().add(aim.clone().multiply(MUZZLE));
    var arrow = turret.block.getWorld().spawnArrow(from, aim, ARROW_SPEED, SPREAD);
    arrow.setPickupStatus(AbstractArrow.PickupStatus.DISALLOWED);
    tags.side(arrow, turret.side);
    turret.block.getWorld().playSound(from, Sound.BLOCK_DISPENSER_LAUNCH, 1, 1);
    turret.shots--;
    if (turret.shots <= 0) remove(turret);
  }

  int count(Side side) {
    return (int) turrets.stream().filter(turret -> turret.side == side).count();
  }
}
