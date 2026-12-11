package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/** Makes nearby hostile mobs glow, including those behind walls. */
final class Tremorsense implements Spell {

  private final SpellSettings.Sway settings;
  private final Toolbox tools;

  Tremorsense(SpellSettings.Sway settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.TREMOR;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var monsters =
        tools.targets().around(caster, at, settings.radius()).stream()
            .filter(Enemy.class::isInstance)
            .filter(target -> tools.targets().affectable(caster, target, Targets.Mode.EFFECT))
            .toList();
    var screened = tools.guard().creatures(caster, monsters);
    if (screened.isEmpty()) {
      return Result.err(CastProblem.nothingAllowed(screened, SpellsCopy.targetMonsterNearby()));
    }
    return Result.ok(() -> {
      var glow =
          Harm.Blow.none()
              .withPotion(PotionEffectType.GLOWING, Magic.ticks(settings.durationSeconds()), 0);
      screened.allowed().forEach(target -> tools.harm().strike(caster, target, glow));
      tools.fx().cast(kind(), at);
    });
  }
}
