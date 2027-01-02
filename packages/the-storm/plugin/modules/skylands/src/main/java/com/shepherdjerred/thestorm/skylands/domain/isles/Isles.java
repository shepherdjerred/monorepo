package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/**
 * The whole world. Every chunk depends only on the plan, the seed and its position, so chunks can
 * be made in any order and by any number of threads.
 */
public final class Isles {
  private final IslesPlan plan;
  private final Ground ground;
  private final Rock rock;
  private final Caves caves;
  private final Ores ores;
  private final Cover cover;
  private final Paths paths;
  private final RoadPainter road;
  private final Hangings hangings;
  private final Woods woods;
  private final Life life;

  /** The columns a thread asked about last. Servers ask for one column in many slices. */
  private final ThreadLocal<@Nullable BiomeColumn[]> columns =
      ThreadLocal.withInitial(() -> new @Nullable BiomeColumn[64]);

  Isles(IslesPlan plan) {
    this.plan = plan;
    ground = new Ground(plan.seed());
    plan.lands().islands().forEach(ground::add);
    plan.lands().arches().forEach(ground::add);
    var villages = new Villages(ground.noise, plan.built().villages());
    rock = new Rock(ground.noise, ground.biomes);
    caves = new Caves(ground.noise);
    ores = new Ores(ground.noise);
    cover = new Cover(ground.noise, villages);
    paths = new Paths(ground, villages);
    road = new RoadPainter(ground, plan.road());
    hangings = new Hangings(ground);
    var sites = plan.built().structures().stream().map(Structure::site).toList();
    woods = new Woods(ground, villages, plan.road(), sites);
    life = new Life(ground, plan.built().structures());
  }

  /**
   * Reads the world from the two texts shipped with the plugin.
   *
   * @param seed the world's seed, which must be the one it was planned for
   */
  public static Isles read(long seed, String plan, String pieces) {
    var read = PlanReader.read(new Words(plan), Pieces.read(new Words(pieces)));
    if (read.seed() != seed) {
      throw new IllegalArgumentException(
          "The plan is for seed " + read.seed() + ", but the world has " + seed);
    }
    return new Isles(read);
  }

  IslesPlan plan() {
    return plan;
  }

  Ground ground() {
    return ground;
  }

  /** Everything except trees, which the server grows with the real Minecraft shapes. */
  public BlockChunk chunk(int cx, int cz) {
    var c = new BlockChunk(cx, cz);
    var near = near(c);
    var patches = new ArrayList<Patch>();
    for (var i : near) {
      if (!i.outside(c, 2)) lay(patches, measure(c, false, (x, z) -> ground.span(i, x, z)));
    }
    for (var p : patches) {
      caves.cut(p);
      ores.scatter(p);
    }
    Settling.dam(c);
    for (var a : ground.arches.at(c.x0(), c.z0())) {
      lay(patches, measure(c, true, (x, z) -> ground.arch(a, x, z)));
    }
    for (var p : patches) cover.grow(p);
    paths.draw(c);
    road.draw(c);
    for (var i : near) hangings.draw(c, i);
    for (var s : plan.built().structures()) if (s.reaches(c)) s.draw(c);
    Settling.settle(c);
    return c;
  }

  private @Nullable Patch measure(BlockChunk c, boolean arch, Patch.Source source) {
    return Patch.measure(c, ground.biomes, arch, source);
  }

  private void lay(List<Patch> patches, @Nullable Patch patch) {
    if (patch == null) return;
    rock.lay(patch);
    patches.add(patch);
  }

  /** The islands that may reach a chunk or hang something into it. */
  private Set<Island> near(BlockChunk c) {
    var out = new LinkedHashSet<Island>();
    for (var x = Grid.square(c.x0() - 20); x <= Grid.square(c.x0() + 35); x++) {
      for (var z = Grid.square(c.z0() - 20); z <= Grid.square(c.z0() + 35); z++) {
        out.addAll(ground.islands.in(x, z));
      }
    }
    return out;
  }

  /** Where trees and ice spikes stand in one chunk. */
  public List<TreeSpot> trees(int cx, int cz) {
    return woods.trees(cx, cz);
  }

  /** Where else one of those trees could stand, the nearest first, if it finds no room. */
  public List<TreeSpot> spares(TreeSpot tree) {
    return woods.spares(tree);
  }

  /** Whether a block is in or right beside a structure. */
  public boolean built(Spot at) {
    for (var s : plan.built().structures()) {
      var site = s.site();
      if (Math.abs(at.y() - site.y()) < 40
          && Math.hypot(at.x() - site.x(), at.z() - site.z()) < site.kind().radius()) return true;
    }
    return false;
  }

  /** Who lives where from the start. */
  public Life life() {
    return life;
  }

  /** Every structure, in the order of the plan, which never changes for this world. */
  public List<Sight> sights() {
    return plan.built().structures().stream().map(Sight::of).toList();
  }

  /** The named cells of every structure, in the order of the plan. */
  public List<Mark> marks() {
    var count = new EnumMap<Kind, Integer>(Kind.class);
    return plan.built().structures().stream()
        .flatMap(s -> {
          var kind = s.site().kind();
          return s.marks(new Mark.Who(kind, count.merge(kind, 1, Integer::sum))).stream();
        })
        .toList();
  }

  /** The road on land, in one box for each chunk it touches. */
  public List<Bounds> road() {
    return plan.road().boxes();
  }

  /** Where somebody new to the world arrives. */
  public Arrival arrival() {
    return Arrival.find(this);
  }

  /** The biome of a block. */
  public IsleBiome biome(int x, int y, int z) {
    var mine = columns.get();
    var slot = (x >> 2 & 7) * 8 + (z >> 2 & 7);
    var column = mine[slot];
    if (column == null || !column.stands(x, z)) {
      column = biomes(x, z);
      mine[slot] = column;
    }
    return column.at(y);
  }

  BiomeColumn biomes(int x, int z) {
    return new BiomeColumn(ground, sky(x, z), x, z);
  }

  /** Biome of open sky: that of the nearest land. */
  private IsleBiome sky(int x, int z) {
    var best = plan.lands().large().getFirst();
    var near = Double.MAX_VALUE;
    for (var l : plan.lands().large()) {
      var d = Math.hypot(x - l.x, z - l.z) - l.r;
      if (d < near) {
        near = d;
        best = l;
      }
    }
    return best.biomes.getFirst();
  }
}
