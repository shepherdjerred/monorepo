package com.shepherdjerred.thestorm.sndbots.adapter.citizens;

import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.WorldCreator;
import org.bukkit.entity.Player;
import org.bukkit.util.BoundingBox;
import org.mockbukkit.mockbukkit.block.BlockMock;
import org.mockbukkit.mockbukkit.world.Coordinate;
import org.mockbukkit.mockbukkit.world.WorldMock;

/** Exact collision shapes for the full blocks and non-colliding fluids/fire in terrain fixtures. */
final class MovementWorldMock extends WorldMock {
  private final java.util.Map<Coordinate, BlockMock> cells = new java.util.HashMap<>();

  MovementWorldMock() {
    super(new WorldCreator("terrain"));
  }

  @Override
  public BlockMock createBlock(Coordinate at) {
    return cells.computeIfAbsent(
        at, point -> new CollisionBlock(new Location(this, point.x, point.y, point.z)));
  }

  boolean collides(Player actor, BoundingBox body) {
    return collides(
        body,
        new CollisionContext(
            java.util.Objects.requireNonNull(
                    actor.getLocation(), "a spawned collision fixture has a location")
                .getY(),
            actor.isSneaking()
                || actor.getInventory().getItemInMainHand().getType() == Material.SCAFFOLDING));
  }

  boolean collides(BoundingBox body) {
    return collides(body, new CollisionContext(body.getMinY(), false));
  }

  private record CollisionContext(double currentFeet, boolean restrictedScaffoldInput) {}

  private boolean collides(BoundingBox body, CollisionContext context) {
    for (var x = (int) Math.floor(body.getMinX()); x < Math.ceil(body.getMaxX()); x++) {
      for (var y = (int) Math.floor(body.getMinY()); y < Math.ceil(body.getMaxY()); y++) {
        for (var z = (int) Math.floor(body.getMinZ()); z < Math.ceil(body.getMaxZ()); z++) {
          var block = (CollisionBlock) getBlockAt(x, y, z);
          if (block.collides(body, context)) return true;
        }
      }
    }
    return false;
  }

  private static final class CollisionBlock extends BlockMock {
    CollisionBlock(Location at) {
      super(Material.AIR, at);
    }

    @Override
    public boolean isPassable() {
      return switch (getType()) {
        case AIR, FIRE, WATER, LAVA, LADDER -> true;
        case STONE,
            STONE_SLAB,
            STONE_STAIRS,
            SANDSTONE_STAIRS,
            OAK_FENCE,
            IRON_BARS,
            REDSTONE_LAMP,
            MAGMA_BLOCK,
            SCAFFOLDING ->
            false;
        default -> throw new IllegalStateException("terrain fixture does not model " + getType());
      };
    }

    @Override
    public BoundingBox getBoundingBox() {
      var size = isPassable() ? 0 : 1;
      // The union of the collision boxes: a stair's is the whole cell.
      var height = getType() == Material.STONE_SLAB ? 0.5 : size;
      return new BoundingBox(getX(), getY(), getZ(), getX() + size, getY() + height, getZ() + size);
    }

    /**
     * Relative collision boxes: a bottom slab, a stone stair rising on its north half, a sandstone
     * stair rising on its east half, iron bars joined north and south, or a cube.
     */
    @Override
    public org.bukkit.util.VoxelShape getCollisionShape() {
      var boxes =
          switch (getType()) {
            case STONE_SLAB -> java.util.List.of(new BoundingBox(0, 0, 0, 1, 0.5, 1));
            // An unconnected post, as vanilla shapes one: a block and a half tall.
            case OAK_FENCE ->
                java.util.List.of(new BoundingBox(0.375, 0, 0.375, 0.625, 1.5, 0.625));
            case STONE_STAIRS ->
                java.util.List.of(
                    new BoundingBox(0, 0, 0, 1, 0.5, 1), new BoundingBox(0, 0.5, 0, 1, 1, 0.5));
            case SANDSTONE_STAIRS ->
                java.util.List.of(
                    new BoundingBox(0, 0, 0, 1, 0.5, 1), new BoundingBox(0.5, 0.5, 0, 1, 1, 1));
            case IRON_BARS -> java.util.List.of(new BoundingBox(0.4375, 0, 0, 0.5625, 1, 1));
            default ->
                isPassable()
                    ? java.util.List.<BoundingBox>of()
                    : java.util.List.of(new BoundingBox(0, 0, 0, 1, 1, 1));
          };
      return new org.bukkit.util.VoxelShape() {
        @Override
        public java.util.Collection<BoundingBox> getBoundingBoxes() {
          return boxes;
        }

        @Override
        public boolean overlaps(BoundingBox other) {
          return boxes.stream()
              .anyMatch(box -> box.clone().shift(getX(), getY(), getZ()).overlaps(other));
        }
      };
    }

    boolean collides(BoundingBox body, CollisionContext context) {
      if (getType() != Material.SCAFFOLDING)
        return !isPassable() && getCollisionShape().overlaps(body);
      if (context.restrictedScaffoldInput())
        throw new IllegalStateException("native scaffold fixture models ordinary climbing input");
      // Native scaffold collision is empty inside/below the cell; its top catches a body above it.
      return context.currentFeet() >= getY() + 1
          && new BoundingBox(getX(), getY() + 0.875, getZ(), getX() + 1, getY() + 1, getZ() + 1)
              .overlaps(body);
    }
  }
}
