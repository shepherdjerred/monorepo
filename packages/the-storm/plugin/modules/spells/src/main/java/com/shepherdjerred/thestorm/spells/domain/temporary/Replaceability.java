package com.shepherdjerred.thestorm.spells.domain.temporary;

/**
 * Which blocks a temporary block may stand in for. The list is an allowlist: only empty space, soft
 * plants, (for Freeze) still water and (for Emberwalk) still lava. Containers, block entities,
 * multi-block structures, ores and every other block are never replaced, so nothing a player owns
 * is ever displaced and no item can drop.
 */
public final class Replaceability {

  private Replaceability() {}

  /** What a spell wants to replace. */
  public enum Mode {
    /** Walls, tombs and platforms: air and soft plants. */
    OPEN_SPACE,
    /** Freeze: still water only. */
    WATER,
    // Spells batch 2
    /** Lights: empty air only, so a light never hides a plant. */
    AIR,
    // Spells batch 3
    /** Emberwalk: still lava only; the revert restores the lava source. */
    LAVA
  }

  public static boolean canReplace(BlockFacts facts, Mode mode) {
    if (facts.blockEntity() || facts.multiBlock()) {
      return false;
    }
    return switch (mode) {
      case OPEN_SPACE ->
          facts.kind() == BlockFacts.Kind.AIR || facts.kind() == BlockFacts.Kind.SOFT;
      case WATER -> facts.kind() == BlockFacts.Kind.WATER_SOURCE;
      case AIR -> facts.kind() == BlockFacts.Kind.AIR;
      // Spells batch 3
      case LAVA -> facts.kind() == BlockFacts.Kind.LAVA_SOURCE;
    };
  }
}
