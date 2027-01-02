package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import com.shepherdjerred.thestorm.skylands.domain.isles.Villages.Lot;
import com.shepherdjerred.thestorm.skylands.domain.isles.Villages.Village;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.OptionalInt;
import org.jspecify.annotations.Nullable;

/**
 * Reads the plan that the planner wrote. Any mismatch is an error: a plan that half fits would make
 * a world with holes in it.
 */
final class PlanReader {
  static final int VERSION = 1;

  private final Words in;
  private final Pieces pieces;
  private final List<Island> islands = new ArrayList<>();
  private final Map<Facing, @Nullable Block[]> turned = new HashMap<>();

  private PlanReader(Words in, Pieces pieces) {
    this.in = in;
    this.pieces = pieces;
  }

  /** One piece turned one way. Its palette is shared by every stamp of it. */
  private record Facing(String piece, int turn) {}

  static IslesPlan read(Words in, Pieces pieces) {
    return new PlanReader(in, pieces).plan();
  }

  private IslesPlan plan() {
    in.expect("isles-plan");
    in.expect(Integer.toString(VERSION));
    in.expect("seed");
    var seed = in.longer();
    var lands = lands();
    var built = built();
    var road = road();
    in.expect("end");
    in.end();
    return new IslesPlan(seed, lands, built, road);
  }

  // ---- islands -------------------------------------------------------------------------------

  private IslesPlan.Lands lands() {
    for (var k = in.count("islands"); k > 0; k--) islands.add(island());
    var large = new ArrayList<Island>();
    for (var k = in.count("lands"); k > 0; k--) large.add(known());
    var arches = new ArrayList<Arch>();
    for (var k = in.count("arches"); k > 0; k--) arches.add(arch());
    return new IslesPlan.Lands(islands, large, arches);
  }

  /**
   * An island, named by its place in the list. That is not its id, which only seeds its ores and
   * has gaps where the planner dropped an island.
   */
  private Island known() {
    return islands.get(in.integer());
  }

  private Island island() {
    var id = in.integer();
    var i = new Island(Shape.valueOf(in.next()), in.longer());
    i.id = id;
    i.x = in.decimal();
    i.y = in.decimal();
    i.z = in.decimal();
    i.r = in.decimal();
    i.elong = in.decimal();
    i.cos = in.decimal();
    i.sin = in.decimal();
    i.height = in.decimal();
    i.depth = in.decimal();
    i.family = Family.valueOf(in.next());
    i.lava = flag();
    i.biomes = Arrays.stream(in.next().split(",", -1)).map(IsleBiome::valueOf).toList();
    for (var k = in.count("plots"); k > 0; k--) i.plots.add(plot());
    for (var k = in.count("quays"); k > 0; k--) i.quays.add(quay());
    return i;
  }

  private boolean flag() {
    return switch (in.next()) {
      case "0" -> false;
      case "1" -> true;
      default -> throw new IllegalArgumentException("Neither 0 nor 1");
    };
  }

  private Plot plot() {
    var at = in.spot();
    var core = in.integer();
    var edge = new Plot.Edge(in.decimal(), in.decimal());
    var depth = in.integer();
    var under = in.next();
    return new Plot(
        at,
        core,
        edge,
        new Plot.Rock(
            depth,
            under.equals("-") ? OptionalInt.empty() : OptionalInt.of(Integer.parseInt(under))));
  }

  private Quay quay() {
    return new Quay(in.spot(), turn(), in.integer(), new Quay.Depth(in.integer(), in.integer()));
  }

  private Arch arch() {
    return new Arch(foot(), foot(), in.decimal(), in.decimal());
  }

  private Arch.Foot foot() {
    return new Arch.Foot(known(), in.decimal(), in.decimal());
  }

  // ---- structures ----------------------------------------------------------------------------

  private IslesPlan.Built built() {
    var structures = new ArrayList<Structure>();
    var villages = new ArrayList<Village>();
    for (var k = in.count("sites"); k > 0; k--) {
      var site = site();
      var lots = new ArrayList<Lot>();
      for (var n = in.count("lots"); n > 0; n--) {
        lots.add(new Lot(in.spot(), turn(), in.integer()));
      }
      if (site.kind() == Kind.VILLAGE) villages.add(new Village(site, lots));
      structures.add(structure(site));
    }
    return new IslesPlan.Built(structures, villages);
  }

  private Site site() {
    var kind = Kind.valueOf(in.next());
    var host = known();
    var other = in.next();
    var lands =
        new Site.Lands(host, other.equals("-") ? null : islands.get(Integer.parseInt(other)));
    return new Site(
        kind,
        lands,
        new Site.Line(in.spot(), in.spot()),
        new Site.Stand(turn(), in.integer(), in.longer()));
  }

  private Structure structure(Site site) {
    var stamps = new ArrayList<Stamp>();
    for (var k = in.count("stamps"); k > 0; k--) stamps.add(stamp());
    var people = new ArrayList<Spot>();
    for (var k = in.count("people"); k > 0; k--) people.add(in.spot());
    return new Structure(site, site.spans() ? shaped() : null, stamps, people);
  }

  /** Quarter turns, where geometry and block states agree only from 0 to 3. */
  private int turn() {
    var turn = in.integer();
    if (turn < 0 || turn > 3) throw new IllegalArgumentException("Not a quarter turn: " + turn);
    return turn;
  }

  private Stamp stamp() {
    var name = in.next();
    var at = in.spot();
    var turn = turn();
    var piece = pieces.get(name);
    var blocks = turned.computeIfAbsent(new Facing(name, turn), k -> piece.turned(turn));
    return new Stamp(piece, at, turn, blocks);
  }

  private Shaped shaped() {
    var palette = new ArrayList<Block>();
    for (var k = in.count("palette"); k > 0; k--) palette.add(Block.of(in.next()));
    var parts = new HashMap<Long, Shaped.Part>();
    for (var k = in.count("parts"); k > 0; k--) {
      parts.put(Grid.key(in.integer(), in.integer()), part(palette.size()));
    }
    return new Shaped(palette, parts);
  }

  private Shaped.Part part(int palette) {
    var low = in.integer();
    var high = in.integer();
    var runs = new ArrayList<Integer>();
    in.runs(
        (high - low + 1) * BlockChunk.LAYER,
        Shaped.SKIP,
        (from, to, value) -> {
          if (value < Shaped.SKIP || value >= palette)
            throw new IllegalArgumentException("Not in the palette: " + value);
          runs.add(value);
          runs.add(to - from);
        });
    return new Shaped.Part(low, high, runs.stream().mapToInt(Integer::intValue).toArray());
  }

  // ---- road ----------------------------------------------------------------------------------

  private Road road() {
    var slabs = new HashMap<Long, Road.Slab>();
    for (var k = in.count("road"); k > 0; k--) {
      slabs.put(Grid.key(in.integer(), in.integer()), slab());
    }
    var lamps = new ArrayList<Road.Lamp>();
    for (var k = in.count("lamps"); k > 0; k--) lamps.add(new Road.Lamp(in.spot(), known()));
    return new Road(slabs, lamps);
  }

  private Road.Slab slab() {
    var low = in.integer();
    var high = in.integer();
    var none = Integer.MIN_VALUE;
    var feet = column(none);
    var bands = column(none);
    var hosts = column(none);
    var bandValues = Road.Band.values();
    var cells = new Road.@Nullable Cell[BlockChunk.LAYER];
    for (var k = 0; k < cells.length; k++) {
      if (feet[k] == none) continue;
      cells[k] = new Road.Cell(feet[k], bandValues[bands[k]], islands.get(hosts[k]));
    }
    return new Road.Slab(cells, low, high);
  }

  /** One number for every column of a chunk. */
  private int[] column(int none) {
    var out = new int[BlockChunk.LAYER];
    in.runs(out.length, none, (from, to, value) -> Arrays.fill(out, from, to, value));
    return out;
  }
}
