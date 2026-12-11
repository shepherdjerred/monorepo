package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.lasting.Volleys;
import java.time.Instant;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/**
 * Telegraphed strikes (Hailstorm; later Meteor, Seismic and Starfall): a ring of the spell's
 * particles marks the target until the first wave lands, then each wave lands on schedule. A volley
 * is called off when its caster leaves, dies, is silenced, or is in a sealed world or another
 * world. Impacts act as the caster: they find victims with {@link Auras#inside} and land blows
 * through {@link Harm}. Main thread only.
 */
public final class Strikes {

  /** How often (in ticks) the telegraph ring is drawn. */
  private static final int TELEGRAPH_EVERY = 4;

  /** What a wave does when it lands. */
  @FunctionalInterface
  public interface Impact {

    /**
     * One wave.
     *
     * @param caster the volley's caster, online and in the target's world
     * @param at where it lands
     * @param wave 0 for the first wave
     */
    void land(Player caster, Location at, int wave);
  }

  /**
   * Where a volley lands.
   *
   * @param kind the spell, whose particles draw the telegraph
   * @param at the point it lands on
   * @param radius the telegraph ring's radius, in blocks
   */
  public record Target(SpellKind kind, Location at, double radius) {
    public Target {
      at = at.clone();
    }
  }

  /** A volley in flight: its target and what each wave does. */
  private record Shot(Target target, Impact impact) {}

  private final Volleys<Shot> volleys = new Volleys<>();
  private final Lasting.Parts parts;
  private int ticks;

  Strikes(Lasting.Parts parts) {
    this.parts = parts;
  }

  /** Sends a volley at {@code target}, telegraphed until it lands as {@code plan} says. */
  public void launch(Player caster, Target target, Volleys.Plan plan, Impact impact) {
    volleys.launch(
        new Volleys.Volley<>(
            caster.getUniqueId(),
            target.kind().id(),
            plan,
            parts.time().instant(),
            new Shot(target, impact)));
  }

  /** Draws telegraphs and lands every wave that is due. */
  void tick(Instant now) {
    ticks++;
    if (ticks % TELEGRAPH_EVERY == 0) {
      for (var volley : volleys.telegraphed()) {
        var target = volley.action().target();
        parts.fx().ring(target.kind(), target.at(), target.radius());
      }
    }
    for (var landing : volleys.due(now)) {
      var volley = landing.volley();
      var shot = volley.action();
      var caster = parts.server().getPlayer(volley.owner());
      if (caster == null
          || !parts.mayKeepCasting(caster, now)
          || !caster.getWorld().equals(shot.target().at().getWorld())) {
        volleys.cancelOwnedBy(volley.owner());
        continue;
      }
      shot.impact().land(caster, shot.target().at().clone(), landing.wave());
    }
  }

  /** Calls off every volley {@code owner} has in flight. */
  void endFor(UUID owner) {
    volleys.cancelOwnedBy(owner);
  }

  /** Calls off every volley, at shutdown. */
  void endAll() {
    volleys.clear();
  }

  /** How many volleys are in flight, for tests. */
  int inFlight() {
    return volleys.size();
  }
}
