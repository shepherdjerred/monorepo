package com.shepherdjerred.thestorm.spells.adapter.paper;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import org.bukkit.entity.Player;

/**
 * Tells listeners the first time a cast lands a blow on a creature, so one cast counts once however
 * many creatures or pulses it lands on. A blow that lands after the same caster casts the same
 * spell again counts for the newer cast. Main thread only; nothing is stored.
 */
public final class SpellHits {

  private record Pending(UUID caster, String spell) {}

  private final Set<Pending> unlanded = new HashSet<>();
  private final List<BiConsumer<Player, String>> listeners = new ArrayList<>();

  public void subscribe(BiConsumer<Player, String> listener) {
    listeners.add(listener);
  }

  /** {@code caster} cast {@code spell}; it has not landed yet. */
  public void cast(UUID caster, String spell) {
    unlanded.add(new Pending(caster, spell));
  }

  /**
   * A blow of {@code caster}'s {@code spell} landed. Listeners get the player the spell holds. A
   * cast dropped by {@link #forget} no longer reaches them.
   */
  public void landed(Player caster, String spell) {
    if (unlanded.remove(new Pending(caster.getUniqueId(), spell))) {
      listeners.forEach(listener -> listener.accept(caster, spell));
    }
  }

  /** Drops what {@code caster} cast that has not landed, when they leave. */
  public void forget(UUID caster) {
    unlanded.removeIf(pending -> pending.caster().equals(caster));
  }
}
