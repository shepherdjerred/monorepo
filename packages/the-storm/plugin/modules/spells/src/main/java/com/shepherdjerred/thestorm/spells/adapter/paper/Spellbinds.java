package com.shepherdjerred.thestorm.spells.adapter.paper;

import java.util.List;
import org.bukkit.event.Listener;

/**
 * Spells that bind the world around a creature for a while, ticked every server tick: {@link Skies}
 * (personal storms, Tempest and Stormlord), {@link TetherTimer} (Tether's chain) and {@link
 * HeldProjectiles} (Time Stop's frozen arrows). Frozen mobs are {@link MobControl#freeze}; frozen
 * players, immunity, last stands and death marks are buffs in {@link SpellState#buffs()} that
 * {@link BuffHooksListener} applies. Each part restores what it changed on its own: on expiry, when
 * its holder or caster leaves or dies, and at shutdown. Main thread only.
 */
public final class Spellbinds {

  private final Skies skies;
  private final TetherTimer tethers;
  private final HeldProjectiles projectiles;

  Spellbinds(Lasting.Parts parts) {
    this.skies = new Skies(parts.server(), parts.time());
    this.tethers = new TetherTimer(parts);
    this.projectiles = new HeldProjectiles(parts);
  }

  /** Personal weather. */
  public Skies skies() {
    return skies;
  }

  /** Chains to a spot. */
  public TetherTimer tethers() {
    return tethers;
  }

  /** Projectiles held in the air. */
  public HeldProjectiles projectiles() {
    return projectiles;
  }

  /** The listeners that end each part with its holder; register each once. */
  List<Listener> listeners() {
    return List.of(skies, tethers, projectiles);
  }

  /** One server tick: clear storms that ran out, yank strays, keep held projectiles still. */
  void tick() {
    skies.tick();
    tethers.tick();
    projectiles.tick();
  }

  /** Ends everything, at shutdown. */
  void endAll() {
    projectiles.endAll();
    tethers.endAll();
    skies.endAll();
  }
}
