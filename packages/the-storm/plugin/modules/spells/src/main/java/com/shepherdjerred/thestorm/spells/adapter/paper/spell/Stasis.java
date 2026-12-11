package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.entity.Player;

/**
 * Stasis (IV): freezes the creature in sight in time for a few seconds. It cannot move, attack or
 * be hurt; a player is locked in place the same way.
 */
final class Stasis implements Spell {

  private final SpellSettings.Targeted settings;
  private final Toolbox tools;

  Stasis(SpellSettings.Targeted settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.STASIS;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    return Aim.creatureEffect(tools, caster, settings.range())
        .map(target ->
            () -> {
              var frozen =
                  Harm.Blow.none()
                      .then(held ->
                          Stills.freeze(tools, caster, held, new Stills.Freeze(kind(), lasts)));
              if (tools.harm().strike(caster, target, frozen)) {
                var chest = Magic.chest(target);
                tools.fx().line(kind(), Magic.chest(caster), chest);
                tools.fx().burst(kind(), chest, 60, target.getWidth());
                tools.fx().ring(kind(), target.getLocation(), target.getWidth() + 0.5);
                tools.fx().sound(kind(), chest);
              }
            });
  }
}
