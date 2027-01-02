package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.BitSet;
import java.util.List;
import java.util.stream.Stream;

/**
 * Finds the cells a player can stand in and connects them. A cell is a node when a player fits (it
 * and the cell above are passable) and something holds them: a standable block below, a ladder in
 * the cell, or water to swim in.
 */
final class NavGraphBuilder {

  private final GridBounds bounds;
  private final int[] nodeOfCell;
  private final List<Integer> cellOfNode = new ArrayList<>();
  private final Footing footing;
  private final WaterTopology water;

  /** The blocks as the movement rules read them, with the sites kept as stops under water. */
  private static final class Cells implements Footing.Cells {
    private final GridBounds bounds;
    private final short[] codes;
    private final BitSet stops = new BitSet();

    Cells(BlockClassification blocks, NavSites sites) {
      bounds = blocks.bounds();
      codes = new short[bounds.volume()];
      for (var index = 0; index < codes.length; index++) {
        var cell = bounds.cell(index);
        codes[index] = (short) CellCode.of(blocks, cell.x(), cell.y(), cell.z());
      }
      Stream.concat(sites.spawns().stream(), sites.bombs().stream())
          .map(NavSites.Site::cell)
          .filter(bounds::contains)
          .forEach(cell -> stops.set(bounds.index(cell)));
    }

    @Override
    public int at(int x, int y, int z) {
      return bounds.contains(x, y, z) ? codes[bounds.index(x, y, z)] : CellCode.OUTSIDE;
    }

    @Override
    public boolean stop(int x, int y, int z) {
      return stops.get(bounds.index(x, y, z));
    }
  }

  private NavGraphBuilder(BlockClassification blocks, NavSites sites) {
    this.bounds = blocks.bounds();
    this.nodeOfCell = new int[bounds.volume()];
    Arrays.fill(nodeOfCell, -1);
    footing = new Footing(new Cells(blocks, sites));
    water = new WaterTopology(bounds, footing);
  }

  static NavGraph build(BlockClassification blocks) {
    return build(blocks, new NavSites(List.of(), List.of()));
  }

  static NavGraph build(BlockClassification blocks, NavSites sites) {
    var builder = new NavGraphBuilder(blocks, sites);
    builder.findNodes();
    return builder.connect();
  }

  private void findNodes() {
    var origin = bounds.origin();
    for (var y = 0; y < bounds.sizeY(); y++) {
      for (var z = 0; z < bounds.sizeZ(); z++) {
        for (var x = 0; x < bounds.sizeX(); x++) {
          var cell = new BlockPos(origin.x() + x, origin.y() + y, origin.z() + z);
          if (footing.node(cell.x(), cell.y(), cell.z())) {
            nodeOfCell[bounds.index(cell)] = cellOfNode.size();
            cellOfNode.add(bounds.index(cell));
          }
        }
      }
    }
  }

  private NavGraph connect() {
    var n = cellOfNode.size();
    var edgeStart = new int[n + 1];
    var targets = new ArrayList<Integer>();
    var hops = new ArrayList<Hop>();
    var costs = new ArrayList<Float>();
    var damage = new ArrayList<Integer>();
    var rules = MoveRules.baking(footing);
    for (var node = 0; node < n; node++) {
      var cell = bounds.cell(cellOfNode.get(node));
      var moves = rules.at(cell.x(), cell.y(), cell.z()).all();
      for (var move = 0; move < moves.count(); move++) {
        targets.add(nodeOfCell[bounds.index(moves.x(move), moves.y(move), moves.z(move))]);
        hops.add(moves.hop(move));
        costs.add(moves.cost(move));
        damage.add(moves.damage(move));
      }
      edgeStart[node + 1] = targets.size();
    }
    var edgeTo = new int[targets.size()];
    var hop = new byte[targets.size()];
    var cost = new float[targets.size()];
    var risk = new int[targets.size()];
    for (var i = 0; i < targets.size(); i++) {
      edgeTo[i] = targets.get(i);
      hop[i] = hops.get(i).code();
      cost[i] = costs.get(i);
      risk[i] = damage.get(i);
    }
    var cells = cellOfNode.stream().mapToInt(Integer::intValue).toArray();
    return new NavGraph(
        bounds,
        new NavGraph.NodeData(
            cells, water.index(cell -> nodeOfCell[cell]), elevations(cells), climbable(cells)),
        new NavGraph.Topology(edgeStart, edgeTo),
        new NavGraph.EdgeData(hop, cost, new EdgeCapabilities(risk, LaunchData.standard(hop))));
  }

  private BitSet climbable(int[] cells) {
    var result = new BitSet(cells.length);
    for (var node = 0; node < cells.length; node++) {
      var cell = bounds.cell(cells[node]);
      result.set(node, CellCode.climbs(footing.at(cell.x(), cell.y(), cell.z())));
    }
    return result;
  }

  private byte[] elevations(int[] cells) {
    var result = new byte[cells.length];
    for (var node = 0; node < cells.length; node++) {
      var cell = bounds.cell(cells[node]);
      result[node] = (byte) footing.halfOffset(cell.x(), cell.y(), cell.z());
    }
    return result;
  }
}
