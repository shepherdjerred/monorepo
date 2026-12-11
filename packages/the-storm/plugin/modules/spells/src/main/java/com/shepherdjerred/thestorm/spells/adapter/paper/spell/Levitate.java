package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/** Levitate (II): the creature in sight floats up for a few seconds; gravity does the rest. */
final class Levitate implements Spell {

  private final SpellSettings.Afflict settings;
  private final Toolbox tools;

  Levitate(SpellSettings.Afflict settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.LEVITATE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var lift =
        Harm.Blow.none()
            .withPotion(
                PotionEffectType.LEVITATION,
                Magic.ticks(settings.durationSeconds()),
                settings.amplifier());
    return Aim.creatureEffect(tools, caster, settings.range())
        .map(target ->
            () -> {
              if (!tools.harm().strike(caster, target, lift)) {
                return;
              }
              tools.fx().line(kind(), caster.getEyeLocation(), Magic.chest(target));
              tools.fx().burst(kind(), target.getLocation(), 16, 0.4);
              tools.fx().sound(kind(), target.getLocation());
            });
  }
}
