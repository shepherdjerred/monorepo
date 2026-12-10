package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import org.bukkit.entity.Player;

/**
 * Overcharge (III): the caster's next melee hit within a few seconds arcs lightning on to more
 * hostile monsters near the one they hit, each that they may harm. The arcs are magic, so they
 * never set off another arc.
 */
final class Overcharge implements Spell {

  private final SpellSettings.Overcharge settings;
  private final Toolbox tools;

  Overcharge(SpellSettings.Overcharge settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.OVERCHARGE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      var id = caster.getUniqueId();
      tools
          .state()
          .buffs()
          .grant(
              new Buffs.Buff(
                  id,
                  id,
                  kind().id(),
                  List.of(
                      new Buffs.Hook.Overcharge(
                          settings.arcs(), settings.damage(), settings.jumpRange())),
                  tools.time().instant().plus(Duration.ofSeconds(settings.durationSeconds()))));
      tools.fx().cast(kind(), Magic.chest(caster));
    });
  }
}
