package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Death Mark (V): marks the creature in sight, which glows for a few seconds. When the mark bursts,
 * a share of all the damage it took meanwhile lands on it again as the caster's blow (if the caster
 * may still harm it). The burst never counts toward a mark, so nothing echoes twice.
 */
final class DeathMark implements Spell {

  private final SpellSettings.DeathMark settings;
  private final Toolbox tools;

  DeathMark(SpellSettings.DeathMark settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.DEATHMARK;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    return Aim.creatureEffect(tools, caster, settings.range())
        .map(target ->
            () -> {
              var mark =
                  Harm.Blow.none()
                      .withPotion(
                          PotionEffectType.GLOWING, Magic.ticks(settings.durationSeconds()), 0)
                      .then(marked ->
                          tools
                              .state()
                              .buffs()
                              .grant(
                                  new Buffs.Buff(
                                      marked.getUniqueId(),
                                      caster.getUniqueId(),
                                      kind().id(),
                                      List.of(
                                          new Buffs.Hook.Accrue(
                                              settings.share(), settings.maxBurst(), 0)),
                                      tools.time().instant().plus(lasts))));
              if (tools.harm().strike(caster, target, mark)) {
                var chest = Magic.chest(target);
                tools.fx().line(kind(), Magic.chest(caster), chest);
                tools.fx().burst(kind(), chest, 30, 0.4);
                tools.fx().sound(kind(), chest);
              }
            });
  }
}
