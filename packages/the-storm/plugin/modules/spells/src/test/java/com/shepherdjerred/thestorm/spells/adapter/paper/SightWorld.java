package com.shepherdjerred.thestorm.spells.adapter.paper;

import static java.nio.charset.StandardCharsets.UTF_8;
import static java.util.Objects.requireNonNull;

import io.papermc.paper.datacomponent.item.ResolvableProfile;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Predicate;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.World;
import org.bukkit.WorldCreator;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LightningStrike;
import org.bukkit.entity.Mannequin;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.event.entity.EntityRegainHealthEvent;
import org.bukkit.util.BoundingBox;
import org.bukkit.util.RayTraceResult;
import org.bukkit.util.Vector;
import org.bukkit.util.VoxelShape;
import org.jspecify.annotations.Nullable;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.attribute.AttributeInstanceMock;
import org.mockbukkit.mockbukkit.block.BlockMock;
import org.mockbukkit.mockbukkit.entity.CowMock;
import org.mockbukkit.mockbukkit.entity.LightningStrikeMock;
import org.mockbukkit.mockbukkit.entity.MannequinMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.entity.SkeletonMock;
import org.mockbukkit.mockbukkit.entity.ZombieMock;
import org.mockbukkit.mockbukkit.world.Coordinate;
import org.mockbukkit.mockbukkit.world.WorldMock;

/**
 * A MockBukkit world, player and monsters that answer the server's ray traces, line of sight and
 * loaded chunks, passable blocks, block temperature, lightning and healing, which MockBukkit leaves
 * unimplemented. Blocks collide as full cubes and creatures as 0.6 by 1.8 boxes; that is enough to
 * aim at a creature, a wall or open ground. The spells under test call the same Paper methods they
 * call on a real server.
 */
final class SightWorld extends WorldMock {

  private static final double STEP = 0.05;
  private static final double HALF_WIDTH = 0.3;
  private static final double HEIGHT = 1.8;
  private static final double EYES = 1.62;

  private final Map<Coordinate, BlockMock> scene = new HashMap<>();
  private final ServerMock server;

  /** A world named {@code name}, which also keys it. */
  SightWorld(ServerMock server, String name) {
    super(new WorldCreator(name));
    this.server = server;
  }

  /** The first solid block along the ray, as a full cube. */
  static @Nullable RayTraceResult blocks(
      World world, Location start, Vector direction, double maxDistance) {
    var from = start.toVector();
    var heading = direction.clone().normalize();
    for (var distance = 0.0; distance <= maxDistance; distance += STEP) {
      var point = from.clone().add(heading.clone().multiply(distance));
      var block = world.getBlockAt(point.getBlockX(), point.getBlockY(), point.getBlockZ());
      if (block.getType().isSolid() || Tag.CAMPFIRES.isTagged(block.getType())) {
        var hit = BoundingBox.of(block).rayTrace(from, heading, maxDistance);
        if (hit != null) {
          return new RayTraceResult(hit.getHitPosition(), block, hit.getHitBlockFace());
        }
      }
    }
    return null;
  }

  private static BoundingBox body(Entity entity, double raySize) {
    var at = entity.getLocation();
    return new BoundingBox(
            at.getX() - HALF_WIDTH,
            at.getY(),
            at.getZ() - HALF_WIDTH,
            at.getX() + HALF_WIDTH,
            at.getY() + HEIGHT,
            at.getZ() + HALF_WIDTH)
        .expand(raySize);
  }

  /** True when no solid block stands between {@code from}'s eyes and {@code to}'s. */
  static boolean sees(Entity from, Entity to) {
    if (!from.getWorld().equals(to.getWorld())) {
      return false;
    }
    var eyes = from.getLocation().add(0, EYES, 0);
    var target = to.getLocation().add(0, EYES, 0);
    var between = target.toVector().subtract(eyes.toVector());
    return between.lengthSquared() == 0
        || blocks(from.getWorld(), eyes, between, between.length()) == null;
  }

  @Override
  public @Nullable RayTraceResult rayTraceBlocks(
      Location start,
      Vector direction,
      double maxDistance,
      FluidCollisionMode fluidCollisionMode,
      boolean ignorePassableBlocks) {
    return blocks(this, start, direction, maxDistance);
  }

  @Override
  public @Nullable RayTraceResult rayTrace(
      Location start,
      Vector direction,
      double maxDistance,
      FluidCollisionMode fluidCollisionMode,
      boolean ignorePassableBlocks,
      double raySize,
      @Nullable Predicate<? super Entity> filter) {
    var block = Optional.ofNullable(blocks(this, start, direction, maxDistance));
    var from = start.toVector();
    var heading = direction.clone().normalize();
    var creature =
        getNearbyEntities(start, maxDistance, maxDistance, maxDistance).stream()
            .filter(entity -> filter == null || filter.test(entity))
            .map(entity -> {
              var hit = body(entity, raySize).rayTrace(from, heading, maxDistance);
              return hit == null
                  ? null
                  : new RayTraceResult(hit.getHitPosition(), entity, hit.getHitBlockFace());
            })
            .filter(hit -> hit != null)
            .min(Comparator.comparingDouble(hit -> hit.getHitPosition().distanceSquared(from)));
    if (creature.isEmpty()) {
      return block.orElse(null);
    }
    if (block.isEmpty()
        || creature.get().getHitPosition().distanceSquared(from)
            < block.get().getHitPosition().distanceSquared(from)) {
      return creature.get();
    }
    return block.get();
  }

  /** Every chunk of this small test world counts as loaded. */
  @Override
  public boolean isChunkLoaded(int x, int z) {
    return true;
  }

  /** Every block is a {@link SceneBlock}, kept here instead of in WorldMock's own cache. */
  @Override
  public BlockMock getBlockAt(Coordinate coordinate) {
    return scene.computeIfAbsent(
        coordinate,
        at -> {
          var plain = super.createBlock(at);
          return new SceneBlock(plain.getType(), plain.getLocation());
        });
  }

  @Override
  public LightningStrike strikeLightningEffect(Location location) {
    var bolt = new LightningStrikeMock(server, UUID.randomUUID());
    bolt.setLocation(location);
    return bolt;
  }

  // Spells batch 4

  /**
   * Spawns a {@link SkinnedMannequin} for a mannequin, since MockBukkit's cannot take a player's
   * skin; every other entity spawns as MockBukkit spawns it.
   */
  @Override
  public <T extends Entity> T spawn(
      Location location,
      Class<T> type,
      @Nullable Consumer<? super T> setup,
      CreatureSpawnEvent.SpawnReason reason) {
    if (type != Mannequin.class) {
      return super.spawn(location, type, setup, reason);
    }
    var mannequin = new SkinnedMannequin(server);
    mannequin.setLocation(location);
    mannequin.setSpawnReason(reason);
    var spawned = type.cast(mannequin);
    if (setup != null) {
      setup.accept(spawned);
    }
    server.registerEntity(mannequin);
    return spawned;
  }

  /** A mannequin that wears whatever skin it is given, as a server's does. */
  static final class SkinnedMannequin extends MannequinMock {
    private @Nullable ResolvableProfile profile;

    SkinnedMannequin(ServerMock server) {
      super(server, UUID.randomUUID());
    }

    @Override
    public ResolvableProfile getProfile() {
      return profile == null ? super.getProfile() : profile;
    }

    @Override
    public void setProfile(ResolvableProfile profile) {
      this.profile = profile;
    }
  }

  /** A block in a temperate biome that creatures pass through unless it is solid. */
  static final class SceneBlock extends BlockMock {

    /** Plains, where rain falls as rain. */
    private static final double TEMPERATURE = 0.8;

    SceneBlock(Material type, Location location) {
      super(type, location);
    }

    @Override
    public double getTemperature() {
      return TEMPERATURE;
    }

    @Override
    public boolean isPassable() {
      return !getType().isSolid();
    }

    @Override
    public VoxelShape getCollisionShape() {
      var boxes =
          isPassable() ? List.<BoundingBox>of() : List.of(new BoundingBox(0, 0, 0, 1, 1, 1));
      return new VoxelShape() {
        @Override
        public Collection<BoundingBox> getBoundingBoxes() {
          return boxes;
        }

        @Override
        public boolean overlaps(BoundingBox body) {
          return boxes.stream().anyMatch(box -> box.overlaps(body));
        }
      };
    }
  }

  /** A player who aims, sees and heals through {@link SightWorld}. */
  static final class SeeingPlayer extends PlayerMock {

    // Spells batch 5
    /** Player attributes the server always has and MockBukkit leaves out, at vanilla defaults. */
    private static final Map<Attribute, Double> PLAYER_DEFAULTS =
        Map.of(
            Attribute.JUMP_STRENGTH, 0.42,
            Attribute.ENTITY_INTERACTION_RANGE, 3.0,
            Attribute.BLOCK_INTERACTION_RANGE, 4.5,
            Attribute.BLOCK_BREAK_SPEED, 1.0,
            Attribute.ATTACK_DAMAGE, 1.0);

    SeeingPlayer(ServerMock server, String name) {
      super(server, name, UUID.nameUUIDFromBytes(name.getBytes(UTF_8)));
      // Spells batch 3: a server player always has a scale, which MockBukkit knows no default for.
      attributes.put(Attribute.SCALE, new AttributeInstanceMock(Attribute.SCALE, 1.0));
      // Spells batch 4: and a knockback resistance (Barkskin), which MockBukkit leaves out.
      attributes.put(
          Attribute.KNOCKBACK_RESISTANCE,
          new AttributeInstanceMock(Attribute.KNOCKBACK_RESISTANCE, 0.0));
      // Spells batch 5: and its jump, reach, mining speed and fists, at their vanilla defaults.
      PLAYER_DEFAULTS.forEach((attribute, value) ->
          attributes.put(attribute, new AttributeInstanceMock(attribute, value)));
    }

    @Override
    public @Nullable RayTraceResult rayTraceBlocks(
        double maxDistance, FluidCollisionMode fluidCollisionMode) {
      var eyes = getEyeLocation();
      return blocks(getWorld(), eyes, eyes.getDirection(), maxDistance);
    }

    @Override
    public boolean hasLineOfSight(Entity other) {
      return sees(this, other);
    }

    @Override
    public BoundingBox getBoundingBox() {
      var feet = getLocation();
      var scale = requireNonNull(attributes.get(Attribute.SCALE)).getValue();
      var extent = HALF_WIDTH * scale;
      return new BoundingBox(
          feet.getX() - extent,
          feet.getY(),
          feet.getZ() - extent,
          feet.getX() + extent,
          feet.getY() + HEIGHT * scale,
          feet.getZ() + extent);
    }

    @Override
    public void heal(double amount, EntityRegainHealthEvent.RegainReason reason) {
      setHealth(Math.min(getMaxHealth(), getHealth() + amount));
    }

    @Override
    public boolean hasLineOfSight(Location location) {
      var eyes = getEyeLocation();
      var between = location.toVector().subtract(eyes.toVector());
      return blocks(getWorld(), eyes, between, between.length()) == null;
    }

    @Override
    public boolean wouldCollideUsing(BoundingBox box) {
      for (var x = (int) Math.floor(box.getMinX()); x < box.getMaxX(); x++) {
        for (var y = (int) Math.floor(box.getMinY()); y < box.getMaxY(); y++) {
          for (var z = (int) Math.floor(box.getMinZ()); z < box.getMaxZ(); z++) {
            var block = getWorld().getBlockAt(x, y, z);
            if (block.getType().isSolid() && BoundingBox.of(block).overlaps(box)) {
              return true;
            }
          }
        }
      }
      return false;
    }
  }

  /** A zombie that sees through {@link SightWorld}, for spells that jump between monsters. */
  static final class SeeingZombie extends ZombieMock {
    SeeingZombie(ServerMock server) {
      super(server, UUID.randomUUID());
    }

    @Override
    public boolean hasLineOfSight(Entity other) {
      return sees(this, other);
    }
  }

  /** A skeleton that sees through {@link SightWorld}. */
  static final class SeeingSkeleton extends SkeletonMock {
    SeeingSkeleton(ServerMock server) {
      super(server, UUID.randomUUID());
    }

    @Override
    public boolean hasLineOfSight(Entity other) {
      return sees(this, other);
    }
  }

  /** A cow that sees through {@link SightWorld}. */
  static final class SeeingCow extends CowMock {
    SeeingCow(ServerMock server) {
      super(server, UUID.randomUUID());
    }

    @Override
    public boolean hasLineOfSight(Entity other) {
      return sees(this, other);
    }
  }
}
