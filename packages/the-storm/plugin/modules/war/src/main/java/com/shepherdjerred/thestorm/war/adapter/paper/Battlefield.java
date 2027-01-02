package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.war.domain.Conquest;
import com.shepherdjerred.thestorm.war.domain.Headcount;
import com.shepherdjerred.thestorm.war.domain.Muster;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.block.BlockFace;

/** The ground a war is fought over: where somebody can stand in each chunk, and the two bases. */
final class Battlefield {

  private final Setup setup;
  private final Map<Tile, List<Spot>> posts = new HashMap<>();

  Battlefield(Setup setup) {
    this.setup = setup;
    setup.site().survey().posts().forEach((cell, spots) -> posts.put(tile(cell), spots));
  }

  static Cell cell(Tile tile) {
    return new Cell(tile.x(), tile.z());
  }

  static Tile tile(Cell cell) {
    return new Tile(cell.x(), cell.z());
  }

  /** Where somebody can stand in {@code tile}; empty when nobody can. */
  List<Spot> posts(Tile tile) {
    return posts.getOrDefault(tile, List.of());
  }

  /** The battlefield's chunks somebody can stand in, entered from the west. */
  Conquest conquest() {
    var capture = setup.config().rules().capture();
    var area = setup.config().demo().ground().of(setup.forces().size());
    var tiles = posts.keySet().stream().filter(area::contains).toList();
    var edge = tiles.stream().filter(tile -> tile.x() == area.from().x()).toList();
    return new Conquest(tiles, edge, capture.seconds(), capture.winShare());
  }

  /**
   * Walking distance between chunks; ground without posts, such as deep water, is no way at all.
   */
  double walk(Tile from, Tile to) {
    return posts.containsKey(from) && posts.containsKey(to)
        ? setup.site().survey().walk(cell(from), cell(to))
        : Double.POSITIVE_INFINITY;
  }

  /** Where the next of {@code side} joins the war. */
  Location muster(Conquest conquest, Side side, Map<Tile, Headcount> standing) {
    return muster(conquest, side, standing, Optional.empty());
  }

  /** Where the next of {@code side} joins the war to walk to {@code rally}, if it is anywhere. */
  Location muster(
      Conquest conquest, Side side, Map<Tile, Headcount> standing, Optional<Tile> rally) {
    return post(side, Muster.ground(conquest, side, standing, way(side, rally)));
  }

  /** Where a player of {@code side} comes back, whose own squad waits in {@code squad}. */
  Location rejoin(
      Conquest conquest, Side side, Map<Tile, Headcount> standing, Optional<Tile> squad) {
    return post(side, Muster.rejoin(conquest, side, standing, way(side, squad)));
  }

  private Muster.Way way(Side side, Optional<Tile> rally) {
    return new Muster.Way(setup.config().rules().joining().depth(side), this::walk, rally);
  }

  /** Somewhere to stand in {@code tile}, or in the base of {@code side} when there is nowhere. */
  private Location post(Side side, Optional<Tile> tile) {
    var choices = tile.map(this::posts).orElseGet(List::of).stream().filter(this::stands).toList();
    if (choices.isEmpty()) return base(side);
    return location(choices.get(setup.context().random().nextInt(choices.size())));
  }

  /** Whether {@code spot} still has ground under it and room to stand in. */
  private boolean stands(Spot spot) {
    // Half a block up, so that somebody on a slab is not taken to be inside it.
    var feet = location(spot).add(0, 0.5, 0).getBlock();
    return feet.isPassable()
        && feet.getRelative(BlockFace.UP).isPassable()
        && !feet.getRelative(BlockFace.DOWN).isPassable();
  }

  /** A post in the base's own chunk, or the base itself when that has none. */
  private Location base(Side side) {
    var base = setup.config().demo().bases().of(side);
    var spots = posts.get(Tile.at(base.x(), base.z()));
    return spots == null
        ? location(base)
        : location(spots.get(setup.context().random().nextInt(spots.size())));
  }

  /** What to look out for from {@code tile}: the nearest enemy ground, or their base. */
  Spot watch(Conquest conquest, Tile tile, Side side) {
    return tile.neighbours().stream()
        .filter(next -> conquest.holds(side.other(), next))
        .map(posts::get)
        .findFirst()
        .map(List::getFirst)
        .orElseGet(() -> {
          var base = setup.config().demo().bases().of(side.other());
          return new Spot(base.x(), base.y(), base.z());
        });
  }

  /** Where in {@code tile} to wait before going into {@code target}: the post nearest to it. */
  Spot edge(Tile tile, Tile target) {
    var middle = location(posts(target).getFirst()).toVector();
    return posts(tile).stream()
        .min(Comparator.comparingDouble(spot -> location(spot).toVector().distanceSquared(middle)))
        .orElseThrow();
  }

  Location location(WarConfig.Block block) {
    return new Location(setup.world(), block.x() + 0.5, block.y(), block.z() + 0.5);
  }

  Location location(Spot spot) {
    return new Location(setup.world(), spot.x(), spot.y(), spot.z());
  }
}
