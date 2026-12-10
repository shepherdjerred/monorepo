package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import org.bukkit.entity.Player;

/**
 * Hex (II): the creature in sight takes more damage from every source for a while. Hexing counts as
 * harming it, so the caster must be allowed to; several hexes do not stack.
 */
final class Hex implements Spell {

  private final SpellSettings.Hex settings;
  private final Toolbox tools;

  Hex(SpellSettings.Hex settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.HEX;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creatureEffect(tools, caster, settings.range())
        .map(target -> {
          var curse =
              Harm.Blow.none()
                  .then(hexed ->
                      tools
                          .state()
                          .buffs()
                          .grant(
                              new Buffs.Buff(
                                  hexed.getUniqueId(),
                                  caster.getUniqueId(),
                                  kind().id(),
                                  List.of(new Buffs.Hook.Vulnerable(settings.multiplier())),
                                  tools
                                      .time()
                                      .instant()
                                      .plus(Duration.ofSeconds(settings.durationSeconds())))));
          return () -> {
            if (tools.harm().strike(caster, target, curse)) {
              tools.fx().line(kind(), caster.getEyeLocation(), Magic.chest(target));
              tools.fx().cast(kind(), Magic.chest(target));
            }
          };
        });
  }
}
