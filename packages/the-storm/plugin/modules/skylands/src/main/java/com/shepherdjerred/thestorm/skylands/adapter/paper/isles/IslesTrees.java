package com.shepherdjerred.thestorm.skylands.adapter.paper.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.IsleBiome;
import com.shepherdjerred.thestorm.skylands.domain.isles.Isles;
import com.shepherdjerred.thestorm.skylands.domain.isles.Spot;
import com.shepherdjerred.thestorm.skylands.domain.isles.TreeSpot;
import java.util.Comparator;
import java.util.Random;
import java.util.Set;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.Tag;
import org.bukkit.TreeType;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Bee;
import org.bukkit.generator.LimitedRegion;

/** Grows the server's own trees where the world wants them. */
final class IslesTrees {
  /** Seeds to try before giving up on a tree. */
  private static final int TRIES = 5;

  /** Above the height of a tree, so that no top of a bamboo is left in the air. */
  private static final int CANE = 8;

  /** Of a thousand trees, how many carry a bee nest, among flowers and elsewhere. */
  private static final int FLOWERY = 90;

  private static final int PLAIN = 12;
  private static final Set<IsleBiome> FLOWERS =
      Set.of(
          IsleBiome.MEADOW,
          IsleBiome.FLOWER_FOREST,
          IsleBiome.SUNFLOWER_PLAINS,
          IsleBiome.CHERRY_GROVE,
          IsleBiome.PLAINS);
  private static final Set<Material> BRUSH =
      Set.of(Material.BAMBOO, Material.BAMBOO_SAPLING, Material.SUGAR_CANE, Material.VINE);
  private static final Set<TreeType> NESTING =
      Set.of(TreeType.TREE, TreeType.BIRCH, TreeType.BIG_TREE, TreeType.CHERRY);

  private final Isles isles;
  private final IslesBlocks blocks;
  private final BlockData nest;

  IslesTrees(Isles isles, IslesBlocks blocks, Server server) {
    this.isles = isles;
    this.blocks = blocks;
    nest = server.createBlockData("minecraft:bee_nest[facing=south,honey_level=0]");
  }

  /** Wide trunks first, because they are the hardest to fit. */
  void grow(LimitedRegion region, int cx, int cz) {
    isles.trees(cx, cz).stream()
        .sorted(Comparator.comparing(t -> !t.wide()))
        .forEach(t -> {
          if (t.type().equals(TreeSpot.ICE)) spike(region, t);
          else tree(region, t);
        });
  }

  private void spike(LimitedRegion region, TreeSpot tree) {
    tree.ice((x, y, z, block) -> {
      if (region.isInRegion(x, y, z)) region.setBlockData(x, y, z, blocks.get(block));
    });
  }

  /** A tree that finds no room, often because another one was faster, moves a few steps. */
  private void tree(LimitedRegion region, TreeSpot tree) {
    if (stands(region, tree)) return;
    for (var spare : isles.spares(tree)) if (stands(region, spare)) return;
  }

  private boolean stands(LimitedRegion region, TreeSpot tree) {
    cut(region, tree);
    var trunk = trunk(region, tree);
    clear(region, trunk);
    root(region, trunk);
    var at = trunk.foot();
    var type = TreeType.valueOf(tree.type());
    var where = new Location(null, at.x(), at.y(), at.z());
    for (var k = 0; k < TRIES; k++) {
      if (!region.generateTree(where, new Random(tree.seed() + k), type)) continue;
      var share = FLOWERS.contains(tree.biome()) ? FLOWERY : PLAIN;
      if (NESTING.contains(type) && Math.floorMod(tree.seed(), 1000) < share) nest(region, at);
      return true;
    }
    return false;
  }

  /**
   * Cuts what grows tall around a tree. Bamboo is solid, and no tree grows through it, cane or
   * vines.
   */
  private static void cut(LimitedRegion region, TreeSpot tree) {
    var at = tree.at();
    var reach = tree.type().endsWith("MUSHROOM") ? 3 : 2;
    var far = reach + (tree.wide() ? 1 : 0);
    for (var dx = -reach; dx <= far; dx++) {
      for (var dz = -reach; dz <= far; dz++) {
        for (var y = at.y() + tree.height() + CANE; y > at.y() - 3; y--) {
          if (BRUSH.contains(region.getType(at.x() + dx, y, at.z() + dz))) {
            region.setType(at.x() + dx, y, at.z() + dz, Material.AIR);
          }
        }
      }
    }
  }

  /**
   * Where a trunk stands.
   *
   * @param width columns along each side
   */
  private record Trunk(Spot foot, int width) {}

  /** Trunks need level room around them, so a tree stands on the highest ground it touches. */
  private static Trunk trunk(LimitedRegion region, TreeSpot tree) {
    var at = tree.at();
    var width = tree.wide() ? 2 : 1;
    var y = at.y();
    while (y < at.y() + 3 && blocked(region, new Trunk(new Spot(at.x(), y, at.z()), width))) y++;
    return new Trunk(new Spot(at.x(), y, at.z()), width);
  }

  private static boolean blocked(LimitedRegion region, Trunk trunk) {
    var at = trunk.foot();
    for (var dx = -1; dx <= trunk.width(); dx++) {
      for (var dz = -1; dz <= trunk.width(); dz++) {
        var type = region.getType(at.x() + dx, at.y(), at.z() + dz);
        if (type.isSolid() && !Tag.LEAVES.isTagged(type)) return true;
      }
    }
    return false;
  }

  /** Takes away the plants around a trunk, which would stop it growing. */
  private static void clear(LimitedRegion region, Trunk trunk) {
    var at = trunk.foot();
    for (var dx = -1; dx <= trunk.width(); dx++) {
      for (var dz = -1; dz <= trunk.width(); dz++) {
        for (var y = at.y(); y < at.y() + 3; y++) {
          var type = region.getType(at.x() + dx, y, at.z() + dz);
          if (!type.isSolid() && type != Material.WATER) {
            region.setType(at.x() + dx, y, at.z() + dz, Material.AIR);
          }
        }
      }
    }
  }

  /** Puts earth under each column of a trunk, down to firm ground. */
  private static void root(LimitedRegion region, Trunk trunk) {
    for (var k = 0; k < trunk.width() * trunk.width(); k++) {
      root(region, trunk.foot(), k);
    }
  }

  private static void root(LimitedRegion region, Spot foot, int column) {
    var x = foot.x() + column % 2;
    var z = foot.z() + column / 2;
    for (var y = foot.y() - 1; y > foot.y() - 7; y--) {
      var ground = region.getType(x, y, z);
      if (ground.isSolid() && (y < foot.y() - 1 || fertile(ground))) return;
      if (ground != Material.WATER) region.setType(x, y, z, Material.DIRT);
    }
  }

  private static boolean fertile(Material ground) {
    return Tag.DIRT.isTagged(ground) || ground == Material.MYCELIUM;
  }

  /** Hangs a nest on the south side of a trunk, under the leaves, with three bees beside it. */
  private void nest(LimitedRegion region, Spot foot) {
    var x = foot.x();
    var z = foot.z() + 1;
    for (var h = 2; h < 8; h++) {
      var y = foot.y() + h;
      if (!hangs(region, new Spot(x, y, z), h)) continue;
      region.setBlockData(x, y, z, nest);
      var bees = new Location(null, x + .5, y, z + 1.5);
      IslesPopulation.spawn(region, bees, Bee.class, 3);
      return;
    }
  }

  private static boolean hangs(LimitedRegion region, Spot at, int height) {
    return Tag.LOGS.isTagged(region.getType(at.x(), at.y(), at.z() - 1))
        && region.isInRegion(at.x(), at.y(), at.z() + 1)
        && region.getType(at.x(), at.y(), at.z()).isAir()
        && (height > 3 || Tag.LEAVES.isTagged(region.getType(at.x(), at.y() + 1, at.z())));
  }
}
