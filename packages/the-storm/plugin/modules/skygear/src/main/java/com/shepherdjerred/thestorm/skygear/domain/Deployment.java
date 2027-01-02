package com.shepherdjerred.thestorm.skygear.domain;

import java.util.List;
import java.util.UUID;

/**
 * A bridge or vent that was built.
 *
 * @param id the serial number on its item
 */
public record Deployment(UUID id, GearKind kind, UUID owner, Site site) {

  /**
   * Where a deployment stands.
   *
   * @param world the world's name
   * @param worldId the world's own id, which changes when a world is reset under the same name
   */
  public record Site(String world, UUID worldId, List<Piece> pieces) {
    public Site {
      pieces = List.copyOf(pieces);
      if (pieces.isEmpty()) {
        throw new IllegalArgumentException("a deployment has at least one block");
      }
    }
  }

  public Deployment {
    if (!kind.isDeployed()) {
      throw new IllegalArgumentException(kind + " is not built into the world");
    }
  }

  /** The pieces in one chunk. */
  public List<Piece> in(int chunkX, int chunkZ) {
    return site.pieces().stream()
        .filter(piece -> piece.at().chunkX() == chunkX && piece.at().chunkZ() == chunkZ)
        .toList();
  }

  public Cell first() {
    return site.pieces().getFirst().at();
  }
}
