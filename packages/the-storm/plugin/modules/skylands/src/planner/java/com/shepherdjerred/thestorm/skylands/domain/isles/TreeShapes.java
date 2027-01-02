package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.Lcg48;

/** Recognisable trees for pictures. In the game the server grows the real ones. */
final class TreeShapes {
  private final BlockChunk c;
  private final TreeSpot tree;
  private final Lcg48 dice;
  private final int x;
  private final int y;
  private final int z;

  private TreeShapes(BlockChunk c, TreeSpot tree) {
    this.c = c;
    this.tree = tree;
    dice = new Lcg48(tree.seed());
    x = tree.at().x();
    y = tree.at().y();
    z = tree.at().z();
  }

  /** A chunk of the world with the trees that reach into it. */
  static BlockChunk chunk(Isles isles, int cx, int cz) {
    var c = isles.chunk(cx, cz);
    for (var k = 0; k < 9; k++) {
      for (var t : isles.trees(cx + k / 3 - 1, cz + k % 3 - 1)) new TreeShapes(c, t).draw();
    }
    return c;
  }

  private void draw() {
    switch (tree.type()) {
      case TreeSpot.ICE -> tree.ice(c::set);
      case "ACACIA" -> acacia();
      case "MANGROVE", "TALL_MANGROVE" -> mangrove();
      case "RED_MUSHROOM" -> red();
      case "BROWN_MUSHROOM" -> brown();
      case "REDWOOD" -> cone(7 + dice.nextInt(4), 1, .36);
      case "TALL_REDWOOD" -> cone(12 + dice.nextInt(5), 1, .24);
      case "MEGA_REDWOOD" -> cone(24 + dice.nextInt(6), 2, .2);
      case "MEGA_PINE" -> pine();
      default -> leafy();
    }
  }

  private void leafy() {
    switch (tree.type()) {
      case "TREE", "SWAMP" -> round(y, 5 + dice.nextInt(2), 2.7, "oak");
      case "BIG_TREE" -> {
        round(y, 9 + dice.nextInt(3), 3.6, "oak");
        bough(new Spot(x + 3, y + 7, z - 1), new Bough("oak", 2.4, 1.8));
      }
      case "BIRCH" -> round(y, 6 + dice.nextInt(2), 2.5, "birch");
      case "TALL_BIRCH" -> round(y, 9 + dice.nextInt(3), 2.5, "birch");
      case "CHERRY" -> {
        round(y, 6 + dice.nextInt(3), 4, "cherry");
        bough(new Spot(x + 3, y + 5, z + 2), new Bough("cherry", 3.2, 2));
      }
      case "DARK_OAK" -> wide(7, new Bough("dark_oak", 4.4, 2.6));
      case "PALE_OAK", "PALE_OAK_CREAKING" -> wide(8, new Bough("pale_oak", 4.3, 2.6));
      case "JUNGLE" -> {
        wide(22 + dice.nextInt(6), new Bough("jungle", 6, 2.8));
        bough(new Spot(x + 4, y + 14, z - 2), new Bough("jungle", 3.4, 2));
      }
      case "SMALL_JUNGLE", "COCOA_TREE" -> round(y, 6 + dice.nextInt(5), 2.9, "jungle");
      case "JUNGLE_BUSH" -> round(y, 1, 2, "jungle");
      default -> throw new IllegalArgumentException("No shape for the tree " + tree.type());
    }
  }

  // ---- parts ---------------------------------------------------------------------------------

  private static Block log(String wood) {
    return Block.of(wood + "_log[axis=y]");
  }

  private static Block leaves(String wood) {
    return Block.of(wood + "_leaves[persistent=true]");
  }

  /**
   * A ball of leaves.
   *
   * @param wide how far it reaches sideways
   * @param high how far up and down
   */
  private record Bough(String wood, double wide, double high) {}

  private void bough(Spot at, Bough b) {
    var salt = dice.nextInt(999);
    var reach = (int) Math.ceil(b.wide());
    for (var dx = -reach; dx <= reach; dx++) {
      for (var dy = -3; dy <= 3; dy++) {
        for (var dz = -reach; dz <= reach; dz++) {
          var roll = (Noise.mix(dx * 73L + dy * 179L + dz * 283L + salt) & 255) / 255.0;
          var out = Math.hypot(Math.hypot(dx, dz) / b.wide(), dy / b.high());
          if (out + .22 * (roll - .3) > 1) continue;
          c.fill(at.x() + dx, at.y() + dy, at.z() + dz, leaves(b.wood()));
        }
      }
    }
  }

  /**
   * @param trunk replaces what is there, as caps do; leaves only fill
   */
  private void disc(int height, double wide, Block block, boolean trunk) {
    var reach = (int) Math.ceil(wide);
    for (var dx = -reach; dx <= reach; dx++) {
      for (var dz = -reach; dz <= reach; dz++) {
        if (Math.hypot(dx, dz) > wide) continue;
        if (trunk) c.set(x + dx, height, z + dz, block);
        else c.fill(x + dx, height, z + dz, block);
      }
    }
  }

  private void trunk(int from, int height, int wide, String wood) {
    for (var k = -1; k < height; k++) {
      for (var q = 0; q < wide * wide; q++) c.set(x + q % wide, from + k, z + q / wide, log(wood));
    }
  }

  private void round(int from, int height, double wide, String wood) {
    var high = Math.max(1.4, wide * .72);
    bough(new Spot(x, from + height, z), new Bough(wood, wide, high));
    trunk(from, height, 1, wood);
  }

  private void wide(int height, Bough crown) {
    bough(new Spot(x, y + height, z), crown);
    trunk(y, height, 2, crown.wood());
  }

  private void cone(int height, int wide, double slope) {
    for (var k = 2; k <= height; k++) {
      disc(y + k, (height - k) * slope + k % 2 * .9, leaves("spruce"), false);
    }
    trunk(y, height, wide, "spruce");
  }

  // ---- trees of their own shape --------------------------------------------------------------

  private void pine() {
    var height = 22 + dice.nextInt(7);
    trunk(y, height, 2, "spruce");
    for (var k = 0; k < 7; k++) disc(y + height - k, 1 + k * .55, leaves("spruce"), false);
  }

  private void acacia() {
    var height = 5 + dice.nextInt(2);
    var lean = dice.nextInt(3) - 1;
    for (var k = 0; k < height; k++) {
      c.set(x + lean * Math.clamp(k - 2, 0, 2), y + k, z, log("acacia"));
    }
    bough(new Spot(x + lean * 2, y + height, z), new Bough("acacia", 3.7, 1.2));
  }

  private void mangrove() {
    var root = Block.of("mangrove_roots");
    for (var k = 0; k < 4; k++) {
      for (var q = -3; q < 3; q++) {
        var far = q < 0 ? 2 : 1;
        c.set(x + Turn.dx(k) * far, y + q, z + Turn.dz(k) * far, root);
      }
    }
    round(y + 2, 6 + dice.nextInt(5), 3.6, "mangrove");
  }

  private int stem() {
    var height = 5 + dice.nextInt(2);
    for (var k = 0; k < height; k++) c.set(x, y + k, z, Block.of("mushroom_stem"));
    return y + height;
  }

  private void red() {
    var top = stem();
    var cap = Block.of("red_mushroom_block");
    for (var k = 0; k < 25; k++) {
      var dx = k % 5 - 2;
      var dz = k / 5 - 2;
      var side = Math.max(Math.abs(dx), Math.abs(dz)) == 2 && Math.abs(dx) != Math.abs(dz);
      for (var down = 0; side && down < 3; down++) c.set(x + dx, top - down, z + dz, cap);
    }
    disc(top + 1, 1.5, cap, true);
  }

  private void brown() {
    var top = stem();
    var cap = Block.of("brown_mushroom_block");
    for (var k = 0; k < 49; k++) {
      var dx = k % 7 - 3;
      var dz = k / 7 - 3;
      if (Math.abs(dx) + Math.abs(dz) < 6) c.set(x + dx, top, z + dz, cap);
    }
  }
}
