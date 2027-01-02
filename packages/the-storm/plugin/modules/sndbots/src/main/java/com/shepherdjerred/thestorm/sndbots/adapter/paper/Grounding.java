package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.domain.geom.AABB;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Standing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.List;
import org.bukkit.World;
import org.bukkit.entity.Player;

/** How it is told whether a body stands on something. */
public enum Grounding {
  /** By the block under its middle, as Search and Destroy's bots were tuned with. */
  CENTRE {
    @Override
    public boolean stands(Player body) {
      return SnapshotCapture.onGround(body);
    }

    @Override
    public boolean holds(World world, Vec3 feet) {
      return false;
    }
  },

  /** By whatever is under any part of its feet, for ground that is all edges after a blast. */
  FOOTPRINT {
    @Override
    public boolean stands(Player body) {
      return holds(body.getWorld(), SnapshotCapture.vec(Places.at(body)));
    }

    @Override
    public boolean holds(World world, Vec3 feet) {
      return Standing.on(feet, cell -> boxes(world, cell));
    }
  };

  public abstract boolean stands(Player body);

  /**
   * Whether a body at {@code feet} is held up by more than a check of the ground under its middle
   * and its corners sees: a body standing on less than that check asks for may not be refused every
   * step off it.
   */
  public abstract boolean holds(World world, Vec3 feet);

  private static List<AABB> boxes(World world, BlockPos cell) {
    var shape = world.getBlockAt(cell.x(), cell.y(), cell.z()).getCollisionShape();
    return shape.getBoundingBoxes().stream()
        .map(box ->
            new AABB(
                new Vec3(box.getMinX(), box.getMinY(), box.getMinZ()),
                new Vec3(box.getMaxX(), box.getMaxY(), box.getMaxZ())))
        .toList();
  }
}
