package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.entity.Player;

/**
 * Charm (II): the hostile monster in sight fights for the caster for a while: it attacks the
 * nearest other hostile monster the caster may harm and never targets the caster. Bosses, immune
 * monsters and scripted NPCs cannot be charmed.
 */
final class Charm implements Spell {

  private final SpellSettings.Targeted settings;
  private final Toolbox tools;

  Charm(SpellSettings.Targeted settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.CHARM;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var duration = Duration.ofSeconds(settings.durationSeconds());
    return Aim.controllableHostile(tools, caster, settings.range())
        .map(mob ->
            () -> {
              var charm = Harm.Blow.none().then(held -> tools.mobs().charm(caster, mob, duration));
              if (tools.harm().strike(caster, mob, charm)) {
                tools.fx().line(kind(), caster.getEyeLocation(), Magic.chest(mob));
                tools.fx().cast(kind(), Magic.chest(mob));
              }
            });
  }
}
