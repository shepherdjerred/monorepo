package com.shepherdjerred.thestorm.sndbots.domain.map;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.shepherdjerred.thestorm.sndbots.domain.team.BombScreens;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashMap;
import java.util.HexFormat;

/**
 * Turns a block classification into a {@link NavArtifact}. Pure: the same blocks and sites always
 * bake the same artifact. Unknown shapes cannot occur because {@link BlockShape} is closed; a
 * classification that lies about its bounds is an error.
 */
public final class MapBaker {

  /** Bump when the analysis changes so stale artifacts are rebaked. */
  public static final int GENERATOR_VERSION = 5;

  private MapBaker() {}

  /** Bakes {@code mapId}. */
  public static NavArtifact bake(String mapId, BlockClassification blocks, NavSites sites) {
    var grid = VoxelGrid.from(blocks);
    var graph = NavGraphBuilder.build(blocks, sites);
    var regions = Regions.build(graph, grid.potentialSight());
    var cover = CoverPoints.build(graph, grid);
    var approaches = ApproachNodes.bake(graph, grid, sites);
    var routes = ApproachRoutes.build(graph, sites, approaches);
    var chokepoints = Chokepoints.build(graph, grid, routes);
    var fields = new HashMap<String, DistanceField>();
    for (var site : sites.spawns()) {
      graph
          .nearestNode(site.cell().feet())
          .ifPresent(node -> fields.put(site.name(), FlowField.toward(graph, node).distance()));
    }
    for (var site : sites.bombs()) {
      var node = approaches.get(site.name());
      if (node != null) fields.put(site.name(), FlowField.toward(graph, node).distance());
    }
    return new NavArtifact(
        NavCodec.FORMAT_VERSION,
        GENERATOR_VERSION,
        mapId,
        sha256(blocks),
        sites,
        grid,
        graph,
        regions,
        cover,
        chokepoints,
        routes,
        fields,
        BombScreens.bake(graph, grid, sites, fields));
  }

  /** The SHA-256 of bounds, shape, sight and slow-terrain classification, as hex. */
  public static String sha256(BlockClassification blocks) {
    return sha256(blocks, false);
  }

  /** Original model-3 classification identity, for explicit offline migration only. */
  public static String model3Sha256(BlockClassification blocks) {
    return sha256(blocks, true);
  }

  private static String sha256(BlockClassification blocks, boolean model3) {
    var digest = sha256Digest();
    var bounds = blocks.bounds();
    digest.update(bounds.toString().getBytes(UTF_8));
    for (var y = 0; y < bounds.sizeY(); y++) {
      for (var z = 0; z < bounds.sizeZ(); z++) {
        digest.update(encodeRow(blocks, y, z, model3));
      }
    }
    return HexFormat.of().formatHex(digest.digest());
  }

  private static MessageDigest sha256Digest() {
    try {
      return MessageDigest.getInstance("SHA-256");
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException("SHA-256 is mandatory in every JDK", e);
    }
  }

  private static byte[] encodeRow(BlockClassification blocks, int y, int z, boolean model3) {
    var bounds = blocks.bounds();
    var origin = bounds.origin();
    var row = new byte[bounds.sizeX()];
    var wy = origin.y() + y;
    var wz = origin.z() + z;
    for (var x = 0; x < bounds.sizeX(); x++) {
      var wx = origin.x() + x;
      var shape = blocks.shape(wx, wy, wz).code();
      var sight = blocks.blocksSight(wx, wy, wz) ? 1 : 0;
      if (model3) {
        row[x] = (byte) (shape << 1 | sight);
      } else {
        var slow = blocks.slowsMovement(wx, wy, wz) ? 1 : 0;
        row[x] = (byte) (shape << 2 | (sight << 1) | slow);
      }
    }
    return row;
  }
}
