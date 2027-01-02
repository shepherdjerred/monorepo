package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.skygear.domain.Column;
import com.shepherdjerred.thestorm.skygear.domain.DeploymentBook;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.Vec;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Vector;

/**
 * Columns of rising air, from opened jars and placed vents.
 *
 * <p>Someone on foot rises by Levitation: the client applies it, so they can still steer out, and
 * it ends by itself a moment after they do. Sneaking sinks instead. A glider gains height while
 * crossing the column.
 */
final class Updrafts {

  /** Server ticks between two calls of {@link #tick}. */
  static final int PERIOD = 2;

  private static final int LINGER = 8;
  private static final double MOST_CLIMB = 0.8;

  /** Calls between two measurements of the columns, which also draw them. */
  private static final int MEASURE = 5;

  private record Jar(String world, Vec base, Instant until) {}

  private record Draught(World world, Column column) {}

  private final GearRuntime runtime;
  private final DeploymentBook book;
  private final List<Jar> jars = new ArrayList<>();
  private final Map<UUID, Location> gliders = new HashMap<>();
  private List<Draught> draughts = List.of();
  private int calls;

  Updrafts(GearRuntime runtime, DeploymentBook book) {
    this.runtime = runtime;
    this.book = book;
  }

  /** {@code player} throws a jar: it opens on the block they look at, or in the air ahead. */
  void open(Player player) {
    var jar = runtime.config().movement().updraft().jar();
    var world = player.getWorld();
    var eye = player.getEyeLocation();
    var hit =
        world.rayTraceBlocks(eye, eye.getDirection(), jar.reach(), FluidCollisionMode.NEVER, true);
    Vector at;
    if (hit == null) {
      at = eye.toVector().add(eye.getDirection().multiply(jar.reach()));
    } else {
      // Just outside the block, so the column does not start inside it.
      at = hit.getHitPosition();
      var face = hit.getHitBlockFace();
      if (face != null) {
        at = at.add(face.getDirection().multiply(0.1));
      }
    }
    var base = new Vec(at.getX(), at.getY(), at.getZ());
    jars.add(new Jar(world.getName(), base, runtime.now().plus(jar.life())));
    calls = 0;
    var place = at.toLocation(world);
    world.playSound(place, Sound.BLOCK_GLASS_BREAK, 1, 1.2f);
    world.playSound(place, Sound.ENTITY_WIND_CHARGE_WIND_BURST, 1, 0.7f);
  }

  void tick() {
    if (calls % MEASURE == 0) {
      measure();
      draughts.forEach(Updrafts::draw);
    }
    calls++;
    for (var draught : draughts) {
      for (var player : draught.world().getPlayers()) {
        lift(player, draught.column());
      }
    }
  }

  private void measure() {
    var now = runtime.now();
    jars.removeIf(jar -> !now.isBefore(jar.until()));
    var found = new ArrayList<Draught>();
    for (var jar : jars) {
      var world = runtime.server().getWorld(jar.world());
      if (world != null) {
        add(found, world, jar.base());
      }
    }
    for (var built : book.standing()) {
      var world = runtime.server().getWorld(built.site().world());
      if (built.kind() == GearKind.UPDRAFT_VENT && world != null) {
        var at = built.first();
        add(found, world, new Vec(at.x() + 0.5, at.y() + 1, at.z() + 0.5));
      }
    }
    draughts = List.copyOf(found);
  }

  private void add(List<Draught> found, World world, Vec base) {
    var x = (int) Math.floor(base.x());
    var z = (int) Math.floor(base.z());
    if (!world.isChunkLoaded(x >> 4, z >> 4)) {
      return;
    }
    var updraft = runtime.config().movement().updraft();
    var foot = (int) Math.floor(base.y());
    var top = 0;
    while (top < updraft.height()
        && foot + top < world.getMaxHeight()
        && world.getBlockAt(x, foot + top, z).isPassable()) {
      top++;
    }
    if (top > 0) {
      found.add(new Draught(world, new Column(base, top, updraft.radius())));
    }
  }

  private static void draw(Draught draught) {
    var column = draught.column();
    var base = column.base();
    for (var up = 0.5; up < column.top(); up += 3) {
      draught
          .world()
          .spawnParticle(
              Particle.CLOUD,
              new Location(draught.world(), base.x(), base.y() + up, base.z()),
              0,
              0,
              1,
              0,
              0.25);
    }
  }

  private void lift(Player player, Column column) {
    var at = GearRuntime.at(player);
    var effect = column.on(GearRuntime.vec(at));
    if (effect == Column.Effect.NONE || !runtime.works(player)) {
      return;
    }
    var rise = runtime.config().movement().updraft().rise();
    if (player.isGliding()) {
      glide(player, at, rise.glide());
    } else if (effect == Column.Effect.RISE && !player.isSneaking()) {
      give(player, PotionEffectType.LEVITATION, rise.level() - 1);
    } else {
      give(player, PotionEffectType.SLOW_FALLING, 0);
    }
  }

  private static void give(Player player, PotionEffectType type, int amplifier) {
    player.addPotionEffect(new PotionEffect(type, LINGER, amplifier, true, false, false));
  }

  /** The server does not know a glider's speed, so it is measured from where they were. */
  private void glide(Player player, Location at, double climb) {
    var before = gliders.put(player.getUniqueId(), at);
    if (before == null
        || !Objects.equals(before.getWorld(), at.getWorld())
        || before.distanceSquared(at) > 16
        || before.distanceSquared(at) == 0) {
      return;
    }
    var speed = at.toVector().subtract(before.toVector()).multiply(1.0 / PERIOD);
    player.setVelocity(speed.setY(Math.min(MOST_CLIMB, speed.getY() + climb * PERIOD)));
  }
}
