package com.shepherdjerred.thestorm.snd.adapter.paper;

import java.util.LinkedHashSet;
import java.util.Set;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;

/**
 * Arrows that hit something stay where they hit until the match resets: in the ground instead of
 * despawning after a minute, and in the body of whoever they struck. Who may pick one up is
 * unchanged, since kits with limited arrows gather theirs again. Main thread only.
 */
final class LandedArrows {

  /** The most arrows left in the ground; past it the oldest goes. */
  static final int MOST = 400;

  /** A despawn clock this far back outlasts any match: an hour, in ticks. */
  static final int LIFETIME_TICKS = -72_000;

  /** Oldest first. */
  private final Set<AbstractArrow> inGround = new LinkedHashSet<>();

  /** {@code arrow} stuck in a block. */
  void inGround(AbstractArrow arrow) {
    arrow.setLifetimeTicks(LIFETIME_TICKS);
    inGround.remove(arrow);
    inGround.add(arrow);
    if (inGround.size() > MOST) {
      var oldest = inGround.iterator().next();
      inGround.remove(oldest);
      oldest.remove();
    }
  }

  /**
   * {@code source} struck {@code victim}: an arrow stays in their body. The rules answer the hit
   * themselves and cancel the server's, which would otherwise bounce the arrow off.
   */
  static void inBody(Entity source, Player victim) {
    if (source instanceof AbstractArrow arrow) {
      victim.setArrowsInBody(victim.getArrowsInBody() + 1, false);
      arrow.remove();
    }
  }

  /** The match reset: every arrow goes. */
  void clear() {
    inGround.forEach(Entity::remove);
    inGround.clear();
  }
}
