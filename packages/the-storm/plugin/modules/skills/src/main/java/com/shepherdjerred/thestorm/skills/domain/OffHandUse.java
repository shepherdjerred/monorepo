package com.shepherdjerred.thestorm.skills.domain;

/**
 * Decides whether a main-hand right-click actually belongs to the off-hand item, so active
 * abilities never ready while the player raises a shield, places a block, eats, or throws from the
 * off-hand.
 *
 * <p>Minecraft offers a right-click to the main hand first and to the off-hand only when the
 * main-hand item has no use of its own. A main-hand tool such as a pickaxe therefore passes the
 * click to the off-hand, and whatever the off-hand does with it is what the player meant.
 */
public final class OffHandUse {

  /** What the off-hand item does with a right-click it receives. */
  public enum OffHandItem {
    /** Empty hand or an item without a right-click use (sticks, gems, torches in the air). */
    INERT,
    /** A shield, which raises on any right-click. */
    SHIELD,
    /** An item that places a block, which only acts when the click targets a block face. */
    PLACEABLE_BLOCK,
    /** An item used from the hand anywhere: food the player can eat, potions, bows, pearls. */
    USABLE
  }

  private OffHandUse() {}

  /**
   * Whether the off-hand claims this right-click.
   *
   * @param offHand what the off-hand item does with a right-click
   * @param mainHandHasUse whether the main-hand item consumes the click itself (bow, rod, trident)
   * @param clickedBlock whether the click targets a block face
   */
  public static boolean claimsRightClick(
      OffHandItem offHand, boolean mainHandHasUse, boolean clickedBlock) {
    if (mainHandHasUse) {
      return false;
    }
    return switch (offHand) {
      case INERT -> false;
      case SHIELD, USABLE -> true;
      case PLACEABLE_BLOCK -> clickedBlock;
    };
  }
}
