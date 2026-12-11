package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/** Slows and briefly freezes the creature in sight. */
final class Chill implements Spell {

  private final SpellSettings.Afflict settings;
  private final Toolbox tools;

  Chill(SpellSettings.Afflict settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.CHILL;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creatureEffect(tools, caster, settings.range())
        .map(target ->
            () -> {
              var ticks = Magic.ticks(settings.durationSeconds());
              var frost =
                  Harm.Blow.none()
                      .withFreeze(target.getMaxFreezeTicks() + 2 * ticks)
                      .withPotion(PotionEffectType.SLOWNESS, ticks, settings.amplifier());
              if (tools.harm().strike(caster, target, frost)) {
                tools.fx().line(kind(), caster.getEyeLocation(), Magic.chest(target));
                tools.fx().cast(kind(), Magic.chest(target));
              }
            });
  }
}
