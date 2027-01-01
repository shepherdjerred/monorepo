package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import java.time.Instant;
import java.time.InstantSource;
import org.bukkit.Server;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/**
 * Spells that outlast their cast, ticked every server tick: {@link Auras} (zones that pulse),
 * {@link Strikes} (telegraphed volleys), {@link AttributeTimers} (timed attribute modifiers) and
 * {@link Strides} (per-tick movement buffs), plus the damage buffs in {@link SpellState#buffs()},
 * which {@link BuffListener} applies. Everything here is in memory and ends when its holder leaves
 * or dies and at shutdown; nothing is written to the world except through {@link TemporaryBlocks}.
 * Main thread only.
 */
public final class Lasting {

  /** What the lasting effects share: the server, the clock and the spell toolkit's checks. */
  record Parts(
      Server server,
      InstantSource time,
      Targets targets,
      Guard guard,
      Harm harm,
      Fx fx,
      SpellState state,
      SealedWorlds sealed) {

    boolean excluded(Entity entity) {
      return sealed.isSealed(entity.getWorld())
          || guard.duels().participating(entity.getUniqueId());
    }

    /**
     * True while {@code caster} may keep an ongoing spell going: online and alive, not silenced,
     * and not in a sealed world.
     */
    boolean mayKeepCasting(Player caster, Instant now) {
      return caster.isOnline()
          && !caster.isDead()
          && !excluded(caster)
          && !state.silences().running(caster.getUniqueId(), now);
    }
  }

  private final Parts parts;
  private final Auras auras;
  private final Strikes strikes;
  private final AttributeTimers modifiers;
  private final Strides strides;
  // Spells batch 5
  private final Bursts bursts;

  Lasting(Parts parts) {
    this.parts = parts;
    this.auras = new Auras(parts);
    this.strikes = new Strikes(parts);
    this.modifiers = new AttributeTimers(parts);
    this.strides = new Strides(parts);
    // Spells batch 5
    this.bursts = new Bursts(parts);
  }

  /** Zones that pulse. */
  public Auras auras() {
    return auras;
  }

  /** Telegraphed strikes. */
  public Strikes strikes() {
    return strikes;
  }

  /** Timed attribute modifiers. */
  public AttributeTimers modifiers() {
    return modifiers;
  }

  /** Per-tick movement buffs. */
  public Strides strides() {
    return strides;
  }

  /** One server tick: expire buffs and modifiers, pulse zones, land strikes, step strides. */
  void tick() {
    var now = parts.time().instant();
    var expired = parts.state().buffs().expire(now);
    modifiers.tick(now);
    auras.tick(now);
    strikes.tick(now);
    strides.tick(now);
    // Spells batch 5
    bursts.land(expired);
  }

  /** Ends everything {@code player} cast or carries: they left or died. */
  void endFor(Player player) {
    var id = player.getUniqueId();
    auras.endFor(id);
    strikes.endFor(id);
    strides.endFor(id);
    endOn(player);
  }

  /** Ends the buffs and modifiers {@code creature} carries: it died. */
  void endOn(LivingEntity creature) {
    modifiers.endFor(creature);
    parts.state().buffs().clear(creature.getUniqueId());
  }

  /** Ends everything, at shutdown, removing every modifier from creatures still loaded. */
  void endAll() {
    auras.endAll();
    strikes.endAll();
    strides.endAll();
    modifiers.endAll();
    parts.state().buffs().clearAll();
  }
}
