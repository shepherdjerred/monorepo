package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;

/**
 * Spells that take hold of the hostile monsters around the caster for a while (Lullaby, Fear). Each
 * monster is controlled through {@link Harm#strike}, so the hold lands only where the caster may
 * still affect it.
 */
final class Holds {

  /** Puts one monster under the spell's control; false when it could not be controlled. */
  @FunctionalInterface
  interface Control {
    boolean take(Player caster, Mob mob, Duration duration);
  }

  /**
   * One spell's hold.
   *
   * @param kind the spell, for its effects
   * @param control what it does to each monster
   */
  record Hold(SpellKind kind, Control control) {}

  private Holds() {}

  static Result<Effect, CastProblem> hostilesAround(
      Toolbox tools, Player caster, SpellSettings.Sway settings, Hold hold) {
    var duration = Duration.ofSeconds(settings.durationSeconds());
    var kind = hold.kind();
    return Aim.controllableHostiles(tools, caster, settings.radius())
        .map(mobs ->
            () -> {
              for (var mob : mobs) {
                var held =
                    Harm.Blow.none().then(ignored -> hold.control().take(caster, mob, duration));
                if (tools.harm().strike(caster, mob, held)) {
                  tools.fx().burst(kind, Magic.chest(mob), 8, 0.3);
                }
              }
              tools.fx().sound(kind, Magic.at(caster));
              tools.fx().ring(kind, Magic.at(caster), settings.radius());
            });
  }
}
