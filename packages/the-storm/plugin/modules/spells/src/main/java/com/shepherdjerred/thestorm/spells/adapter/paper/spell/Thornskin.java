package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import org.bukkit.entity.Player;

/**
 * Thornskin (II): for a while, whatever hits the caster in melee takes damage back, if the caster
 * may harm it. The thorns are magic, so they never prick another Thornskin in turn.
 */
final class Thornskin implements Spell {

  private final SpellSettings.Thorns settings;
  private final Toolbox tools;

  Thornskin(SpellSettings.Thorns settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.THORNSKIN;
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
                  List.of(new Buffs.Hook.Reflect(settings.damage(), 0)),
                  tools.time().instant().plus(Duration.ofSeconds(settings.durationSeconds()))));
      tools.fx().cast(kind(), Magic.chest(caster));
    });
  }
}
