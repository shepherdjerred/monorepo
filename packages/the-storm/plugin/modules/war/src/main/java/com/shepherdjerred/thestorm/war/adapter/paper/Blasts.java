package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.app.battle.Danger;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.war.domain.Flight;
import com.shepherdjerred.thestorm.war.domain.Point;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Toll;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.DoubleStream;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.TileState;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.util.Vector;

/** What blows up: bomb arrows, thrown satchels and sappers. */
final class Blasts {

  /** How close a sapper gets before it lights its fuse. */
  private static final double SAPPER_REACH = 3;

  /** A blast hurts fighters as many blocks away as this many times its power. */
  private static final double REACH_PER_POWER = 2;

  /** How long an arrow is followed to see where it lands. */
  private static final int FLIGHT_TICKS = 80;

  /** How wide of a fighter an arrow still hits. */
  private static final double ARROW_GIRTH = 0.3;

  private static final double THROW = 0.9;
  private static final int TICKS = 20;

  /** A sapper's burning fuse: where it is, and how many seconds are left. */
  private record Fuse(Location at, double left) {}

  private final WarConfig.Explosives rules;
  private final Ranks ranks;
  private final Turrets turrets;
  private final Tags tags;
  private final Map<UUID, Fuse> fuses = new HashMap<>();
  private int blasts;
  private double harm = 1;

  Blasts(WarConfig.Explosives rules, Ranks ranks, Turrets turrets, Tags tags) {
    this.rules = rules;
    this.ranks = ranks;
    this.turrets = turrets;
    this.tags = tags;
  }

  /** A bomb arrow of {@code level} fired by {@code shooter} landed. */
  void land(Entity arrow, Entity shooter, int level) {
    var at = arrow.getLocation();
    arrow.remove();
    harm = rules.bombBow().harm(level);
    blast(shooter, at, rules.bombBow().potencies().get(level).power());
    harm = 1;
  }

  private void blast(Entity source, Location at, double power) {
    blasts++;
    // Whoever set it off is hurt as well.
    at.getWorld().createExplosion(source, at, (float) power, false, true, false);
  }

  /** What the blast going off now multiplies its damage to fighters by. */
  double harm() {
    return harm;
  }

  int count() {
    return blasts;
  }

  void toss(Player player, Side side) {
    var from = player.getEyeLocation();
    var satchel =
        player
            .getWorld()
            .spawn(
                from,
                TNTPrimed.class,
                tnt -> {
                  tnt.setSource(player);
                  tnt.setFuseTicks((int) Math.round(rules.satchel().fuseSeconds() * TICKS));
                  tnt.setYield((float) rules.satchel().power());
                  tags.side(tnt, side);
                });
    satchel.setVelocity(from.getDirection().multiply(THROW));
    player.getWorld().playSound(from, Sound.ENTITY_TNT_PRIMED, 1, 1);
  }

  /**
   * Keeps what a blast must not destroy out of {@code blocks}. Signs and chests stay: what is in
   * them would be lost if the server died before the town is put back. Turrets do not.
   */
  void spare(List<Block> blocks) {
    blocks.removeIf(block -> block.getState(false) instanceof TileState && !turrets.is(block));
  }

  /**
   * Burns the sapper's fuse, lighting it beside an enemy; it blows up with its charge. It neither
   * lights the fuse nor lets it burn out with more friends than enemies in reach: then it puts it
   * out, and may light it again.
   */
  void sap(LivingEntity sapper, Side side, double seconds) {
    var at = sapper.getLocation();
    var id = sapper.getUniqueId();
    var fuse = fuses.get(id);
    if (fuse == null) {
      if (!foeAt(side, at) || !toll(sapper, side).worthIt()) return;
      fuses.put(id, new Fuse(at, rules.satchel().fuseSeconds()));
      sapper.getWorld().playSound(at, Sound.ENTITY_CREEPER_PRIMED, 1.5F, 1);
      return;
    }
    sapper
        .getWorld()
        .spawnParticle(Particle.FLAME, at.clone().add(0, 1.2, 0), 8, 0.3, 0.4, 0.3, 0.02);
    if (fuse.left() > seconds) {
      fuses.put(id, new Fuse(at, fuse.left() - seconds));
      return;
    }
    fuses.remove(id);
    if (!toll(sapper, side).worthIt()) {
      sapper.getWorld().playSound(at, Sound.BLOCK_FIRE_EXTINGUISH, 1, 1);
      return;
    }
    blast(sapper, at.add(0, 0.5, 0), rules.satchel().power());
    if (!sapper.isDead()) sapper.setHealth(0);
  }

  private boolean foeAt(Side side, Location at) {
    return ranks.nearestFoe(side, at, SAPPER_REACH).isPresent()
        || turrets.near(side.other(), at, SAPPER_REACH);
  }

  /** Whom {@code sapper}'s charge would catch besides itself. */
  private Toll toll(LivingEntity sapper, Side side) {
    return toll(
        side,
        sapper.getLocation(),
        rules.satchel().power(),
        ranks.of(side).stream().filter(friend -> !friend.equals(sapper)).toList());
  }

  private Toll toll(Side side, Location at, double power, List<LivingEntity> friends) {
    return Toll.of(
        power * REACH_PER_POWER,
        DoubleStream.concat(distances(friends, at), turrets.distances(side, at)),
        DoubleStream.concat(
            distances(ranks.of(side.other()), at), turrets.distances(side.other(), at)));
  }

  private static DoubleStream distances(List<LivingEntity> fighters, Location from) {
    return fighters.stream().mapToDouble(fighter -> fighter.getLocation().distance(from));
  }

  /**
   * Whether {@code archer}'s {@code arrow} may be a bomb of {@code power}: it lands somewhere, and
   * not where it would catch more friends than enemies. The archer is one of its own friends.
   */
  boolean worthFiring(Projectile arrow, LivingEntity archer, double power) {
    var side = ranks.side(archer.getUniqueId()).orElseThrow();
    return landing(arrow, archer)
        .filter(at -> toll(side, at, power, ranks.of(side)).worthIt())
        .isPresent();
  }

  /** Where {@code arrow} will hit something, if everybody stands still. */
  private static Optional<Location> landing(Projectile arrow, LivingEntity archer) {
    var world = arrow.getWorld();
    var flight = new Flight(point(arrow.getLocation().toVector()), point(arrow.getVelocity()));
    for (var tick = 0; tick < FLIGHT_TICKS; tick++) {
      var way = vector(flight.velocity());
      if (way.isZero()) return Optional.empty();
      var hit =
          world.rayTrace(
              vector(flight.at()).toLocation(world),
              way,
              way.length(),
              FluidCollisionMode.NEVER,
              true,
              ARROW_GIRTH,
              entity -> entity instanceof LivingEntity && !entity.equals(archer));
      if (hit != null) return Optional.of(hit.getHitPosition().toLocation(world));
      flight = flight.next();
    }
    return Optional.empty();
  }

  private static Point point(Vector from) {
    return new Point(from.getX(), from.getY(), from.getZ());
  }

  private static Vector vector(Point from) {
    return new Vector(from.x(), from.y(), from.z());
  }

  /** Everything about to blow up in {@code world}: lit TNT, whoever's it is, and lit sappers. */
  List<Danger> dangers(World world) {
    var dangers = new ArrayList<Danger>();
    for (var tnt : world.getEntitiesByClass(TNTPrimed.class)) {
      if (tnt.getYield() > 0) {
        dangers.add(danger(tnt.getLocation(), tnt.getYield(), Optional.empty()));
      }
    }
    fuses.forEach((sapper, fuse) ->
        dangers.add(danger(fuse.at(), rules.satchel().power(), Optional.of(sapper))));
    return dangers;
  }

  private static Danger danger(Location at, double power, Optional<UUID> carrier) {
    return new Danger(new Spot(at.getX(), at.getY(), at.getZ()), power * REACH_PER_POWER, carrier);
  }

  /** A sapper beaten before it blew up takes its fuse with it. */
  void defuse(UUID sapper) {
    fuses.remove(sapper);
  }
}
