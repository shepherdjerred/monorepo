package com.shepherdjerred.thestorm.spells.adapter.paper;

import java.util.EnumSet;
import java.util.Set;
import org.bukkit.event.entity.EntityDamageEvent.DamageCause;

/**
 * Damage no spell may block: falling out of the world, {@code /kill} and the world border. Frozen
 * creatures, immunity bubbles and last stands all let it through, as vanilla invulnerability and
 * totems do, so nothing a spell grants can trap a creature in the void.
 */
final class Unblockable {

  private static final Set<DamageCause> CAUSES =
      EnumSet.of(DamageCause.VOID, DamageCause.KILL, DamageCause.WORLD_BORDER);

  private Unblockable() {}

  /** True when damage of {@code cause} goes through every spell's protection. */
  static boolean bypasses(DamageCause cause) {
    return CAUSES.contains(cause);
  }
}
