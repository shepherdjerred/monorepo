package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.List;
import java.util.Optional;

/**
 * A generated town for bakes of a battlefield's size: hills, a river with bridges, streets, houses
 * of one or two floors with doors, windows, ladders and stairs, trees, a cellar tunnel and a town
 * wall with gates. The same size and seed always build the same town.
 */
public final class SyntheticTown implements BlockClassification {

  private static final int CHUNK = 16;
  private static final int FLOOR = 60;
  private static final int SEA = 68;
  private static final int LOT = 24;
  private static final int STREET = 5;
  private static final int STOREY = 4;

  private final GridBounds bounds;
  private final int seed;
  private final byte[] shapes;
  private final byte[] halfSteps;
  private final BlockShape[] byCode = new BlockShape[BlockShape.values().length];

  /** A town of {@code chunksX} by {@code chunksZ} chunks, {@code height} cells from the bottom. */
  public SyntheticTown(int chunksX, int chunksZ, int height, int seed) {
    this.seed = seed;
    bounds = new GridBounds(new BlockPos(-32, FLOOR, 48), chunksX * CHUNK, height, chunksZ * CHUNK);
    shapes = new byte[bounds.volume()];
    halfSteps = new byte[bounds.volume()];
    for (var shape : BlockShape.values()) byCode[shape.code()] = shape;
    java.util.Arrays.fill(shapes, BlockShape.PASSABLE.code());
    for (var z = 0; z < bounds.sizeZ(); z++) {
      for (var x = 0; x < bounds.sizeX(); x++) ground(x, z);
    }
    townWall();
    for (var z = 0; z + LOT <= bounds.sizeZ(); z += LOT) {
      for (var x = 0; x + LOT <= bounds.sizeX(); x += LOT) lot(x, z);
    }
  }

  /** The two bases a battle is surveyed from, in opposite corners of the streets. */
  public NavSites bases() {
    return new NavSites(
        List.of(
            new NavSites.Site("attackers-base", Optional.of("attackers"), street(LOT + 2, LOT + 2)),
            new NavSites.Site(
                "defenders-base",
                Optional.of("defenders"),
                street(
                    (bounds.sizeX() / LOT - 1) * LOT + 2, (bounds.sizeZ() / LOT - 1) * LOT + 2))),
        List.of());
  }

  /** The same town with a bomb in the street by each base, as a Search and Destroy map has. */
  public NavSites bombs() {
    return new NavSites(
        bases().spawns(),
        List.of(
            new NavSites.Site("red-bomb", Optional.of("red"), street(2 * LOT + 2, LOT + 2)),
            new NavSites.Site("blue-bomb", Optional.of("blue"), street(LOT + 2, 2 * LOT + 2))));
  }

  private BlockPos street(int x, int z) {
    return bounds.origin().offset(x, height(x, z) + 1, z);
  }

  private static boolean road(int x, int z) {
    return x % LOT < STREET || z % LOT < STREET;
  }

  private boolean river(int x, int z) {
    return shore(x, z) <= 0;
  }

  /** How far a column is from the river's edge; zero or less in the water. */
  private int shore(int x, int z) {
    return Math.abs(z - bounds.sizeZ() / 2 - noise(x, 0, 40, 24) + 12) - 4;
  }

  /** Ground level above the bottom of the bounds. */
  private int height(int x, int z) {
    if (river(x, z)) return x % LOT < STREET ? SEA - FLOOR + 1 : SEA - FLOOR - 3;
    var hill = noise(x, z, 48, 12) + noise(x + 999, z, 16, 3);
    return SEA - FLOOR + 1 + Math.min(hill, shore(x, z) / 2);
  }

  private void ground(int x, int z) {
    var top = height(x, z);
    for (var y = 0; y <= top; y++) set(x, y, z, BlockShape.FULL);
    for (var y = top + 1; y <= SEA - FLOOR; y++) set(x, y, z, BlockShape.LIQUID);
    if (z % 72 >= 40 && z % 72 <= 42 && top > 6)
      for (var y = 2; y <= 4; y++) set(x, y, z, BlockShape.PASSABLE);
    if (!road(x, z) && top > SEA - FLOOR && hash(x, z, 7) % 90 == 0) tree(x, top + 1, z);
    if (road(x, z) && hash(x, z, 3) % 60 == 0) set(x, top + 1, z, BlockShape.SLAB_BOTTOM);
  }

  private void tree(int x, int y, int z) {
    for (var dy = 3; dy <= 5; dy++)
      for (var dz = -2; dz <= 2; dz++)
        for (var dx = -2; dx <= 2; dx++) set(x + dx, y + dy, z + dz, BlockShape.FULL);
    for (var dy = 0; dy < 4; dy++) set(x, y + dy, z, BlockShape.FULL);
  }

  /** Three thick and six high along two sides of the inner town, open where a street crosses it. */
  private void townWall() {
    var x0 = 2 * LOT + STREET;
    for (var z = 0; z < bounds.sizeZ(); z++) {
      if (z % LOT < STREET || river(x0, z)) continue;
      for (var dx = 0; dx < 3; dx++) {
        for (var y = 1; y <= 6; y++) set(x0 + dx, height(x0, z) + y, z, BlockShape.FULL);
      }
      set(x0, height(x0, z) + 7, z, BlockShape.FENCE);
    }
  }

  private void lot(int x, int z) {
    var kind = hash(x, z, 11) % 10;
    var wide = LOT - STREET - 4 - hash(x, z, 13) % 4;
    var deep = LOT - STREET - 4 - hash(x, z, 17) % 4;
    var x0 = x + STREET + 2;
    var z0 = z + STREET + 2;
    if (kind >= 8 || x == 2 * LOT || river(x0 + wide / 2, z0) || river(x0, z0 + deep)) return;
    var base = height(x0 + wide / 2, z0);
    var floors = 1 + kind % 2;
    for (var floor = 0; floor < floors; floor++)
      storey(new Room(new BlockPos(x0, base + floor * STOREY, z0), wide, deep), floor);
    roof(new Room(new BlockPos(x0, base + floors * STOREY, z0), wide, deep));
    for (var dz = 1; dz <= 2; dz++) porch(x0 + wide / 2, base, z0 - dz);
    for (var y = base + 1; y <= base + floors * STOREY; y++)
      set(x0 + 1, y, z0 + 1, BlockShape.LADDER);
  }

  private record Room(BlockPos corner, int wide, int deep) {
    boolean wall(int dx, int dz) {
      return dx == 0 || dz == 0 || dx == wide - 1 || dz == deep - 1;
    }
  }

  private void porch(int x, int base, int z) {
    set(x, base, z, BlockShape.FULL);
    for (var y = 1; y <= 3; y++) set(x, base + y, z, BlockShape.PASSABLE);
  }

  private void storey(Room room, int floor) {
    slab(
        room,
        (dx, dz) -> {
          for (var dy = 1; dy < STOREY; dy++)
            set(
                room.corner().x() + dx,
                room.corner().y() + dy,
                room.corner().z() + dz,
                inside(room, floor, new BlockPos(dx, dy, dz)));
        });
  }

  /** What stands on one cell of a room's floor. */
  private interface Above {
    void build(int dx, int dz);
  }

  private void slab(Room room, Above above) {
    for (var dz = 0; dz < room.deep(); dz++) {
      for (var dx = 0; dx < room.wide(); dx++) {
        set(room.corner().x() + dx, room.corner().y(), room.corner().z() + dz, BlockShape.FULL);
        above.build(dx, dz);
      }
    }
  }

  private static BlockShape inside(Room room, int floor, BlockPos at) {
    var dx = at.x();
    var dy = at.y();
    var dz = at.z();
    var door = dx == room.wide() / 2 && dy <= 2;
    if (dz == 0 && floor == 0 && door) return BlockShape.DOOR;
    if (dz == room.deep() / 2 && !door) return BlockShape.FULL;
    if (!room.wall(dx, dz)) return BlockShape.PASSABLE;
    return dy == 2 && (dx + dz) % 4 == 2 ? BlockShape.PANE : BlockShape.FULL;
  }

  private void roof(Room room) {
    slab(room, (dx, dz) -> slope(room, dx, dz));
  }

  /** Stairs up the back half of a roof, clear of the ladder's shaft. */
  private void slope(Room room, int dx, int dz) {
    if (dz < room.deep() / 2 || dx < 2) return;
    var x = room.corner().x() + dx;
    var z = room.corner().z() + dz;
    var step = Math.min(3, dz - room.deep() / 2);
    for (var up = 1; up < step; up++) set(x, room.corner().y() + up, z, BlockShape.FULL);
    var top = room.corner().y() + Math.max(1, step);
    set(x, top, z, BlockShape.STAIRS);
    halfSteps[index(x, top, z)] =
        (byte) StairQuarters.halfStep(StairQuarters.Facing.SOUTH, StairQuarters.Shape.STRAIGHT);
  }

  private void set(int x, int y, int z, BlockShape shape) {
    if (x < 0 || x >= bounds.sizeX() || z < 0 || z >= bounds.sizeZ() || y >= bounds.sizeY()) return;
    shapes[index(x, y, z)] = shape.code();
    halfSteps[index(x, y, z)] = 0;
  }

  private int index(int x, int y, int z) {
    return (y * bounds.sizeZ() + z) * bounds.sizeX() + x;
  }

  /** Smooth whole-number noise from 0 to {@code rise}, a hill every {@code period} blocks. */
  private int noise(int x, int z, int period, int rise) {
    var cx = x / period;
    var cz = z / period;
    var fx = x % period;
    var fz = z % period;
    var near = mix(hash(cx, cz, 23) % 100, hash(cx + 1, cz, 23) % 100, fx, period);
    var far = mix(hash(cx, cz + 1, 23) % 100, hash(cx + 1, cz + 1, 23) % 100, fx, period);
    return mix(near, far, fz, period) * rise / 100;
  }

  private static int mix(int from, int to, int at, int period) {
    return (from * (period - at) + to * at) / period;
  }

  private int hash(int x, int z, int salt) {
    var mixed = (x * 0x9E3779B1) ^ (z * 0x85EBCA77) ^ ((seed * 31 + salt) * 0xC2B2AE3D);
    mixed = (mixed ^ (mixed >>> 15)) * 0x2C1B3C6D;
    mixed = (mixed ^ (mixed >>> 12)) * 0x297A2D39;
    return (mixed ^ (mixed >>> 15)) >>> 1;
  }

  @Override
  public GridBounds bounds() {
    return bounds;
  }

  @Override
  public BlockShape shape(int x, int y, int z) {
    return byCode[shapes[bounds.index(x, y, z)]];
  }

  @Override
  public boolean blocksSight(int x, int y, int z) {
    var shape = shape(x, y, z);
    return shape == BlockShape.DOOR
        || (shape.blocksMovement() && shape != BlockShape.PANE && shape != BlockShape.FENCE);
  }

  @Override
  public int halfStepQuarters(int x, int y, int z) {
    return halfSteps[bounds.index(x, y, z)];
  }

  @Override
  public boolean slowsMovement(int x, int y, int z) {
    return shape(x, y, z) == BlockShape.PASSABLE && hash(x * 31 + y, z, 29) % 4000 == 0;
  }
}
