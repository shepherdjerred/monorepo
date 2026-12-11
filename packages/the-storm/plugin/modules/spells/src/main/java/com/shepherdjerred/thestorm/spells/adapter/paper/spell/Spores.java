package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Spores (II): a cloud of spores hangs where the caster looks and poisons the creatures inside.
 * Each second asks the guard again, so players with PvP off and animals in a claim are spared.
 */
final class Spores implements Spell {

  private static final Duration PULSE = Duration.ofSeconds(1);

  private final SpellSettings.Cloud settings;
  private final Toolbox tools;

  Spores(SpellSettings.Cloud settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SPORES;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Sights.point(tools, caster, settings.range())
        .map(point -> {
          var centre = point.clone().add(0, 0.5, 0);
          var poison =
              Harm.Blow.none()
                  .withPotion(
                      PotionEffectType.POISON,
                      Magic.ticks(settings.poisonSeconds()),
                      settings.amplifier());
          return () -> {
            tools
                .lasting()
                .auras()
                .cloud(
                    caster,
                    centre,
                    new Auras.Aura(
                        kind(),
                        settings.radius(),
                        PULSE,
                        Duration.ofSeconds(settings.durationSeconds())),
                    poison);
            tools.fx().sound(kind(), centre);
          };
        });
  }
}
