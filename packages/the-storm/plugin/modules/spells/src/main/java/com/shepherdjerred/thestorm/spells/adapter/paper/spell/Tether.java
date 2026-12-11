package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.TetherTimer;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.entity.Player;

/**
 * Tether (II): chains the creature in sight to the spot where it stands. For a while, whenever it
 * strays past the leash it is yanked back; each yank is the caster's blow, so a claim or PvP that
 * protects the creature breaks the chain.
 */
final class Tether implements Spell {

  private final SpellSettings.Tether settings;
  private final Toolbox tools;

  Tether(SpellSettings.Tether settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.TETHER;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var leash =
        new TetherTimer.Leash(
            kind(),
            settings.leash(),
            settings.strength(),
            Duration.ofSeconds(settings.durationSeconds()));
    return Aim.creatureEffect(tools, caster, settings.range())
        .map(target ->
            () -> {
              var anchor = target.getLocation();
              var chain =
                  Harm.Blow.none()
                      .then(held -> tools.binds().tethers().bind(caster, held, anchor, leash));
              if (tools.harm().strike(caster, target, chain)) {
                tools.fx().line(kind(), Magic.chest(caster), Magic.chest(target));
                tools.fx().ring(kind(), anchor, settings.leash());
                tools.fx().sound(kind(), anchor);
              }
            });
  }
}
