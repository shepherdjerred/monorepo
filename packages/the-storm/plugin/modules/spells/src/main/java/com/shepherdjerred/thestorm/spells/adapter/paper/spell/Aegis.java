package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Aegis (V): a golden bubble closes around the caster and every ally near them (town members and
 * their own pets): for a few seconds none of them takes any damage. Holding it slows the caster. It
 * only helps, so it reaches allies wherever they stand; the void and {@code /kill} still reach
 * them.
 */
final class Aegis implements Spell {

  /** How often the bubbles shimmer. */
  private static final Duration SHIMMER = Duration.ofMillis(500);

  private final SpellSettings.Aegis settings;
  private final Toolbox tools;

  Aegis(SpellSettings.Aegis settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.AEGIS;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var allies = tools.allies().around(caster, settings.radius());
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    return Result.ok(() -> {
      var until = tools.time().instant().plus(lasts);
      var shielded = allies.stream().map(LivingEntity::getUniqueId).toList();
      for (var ally : allies) {
        tools
            .state()
            .buffs()
            .grant(
                new Buffs.Buff(
                    ally.getUniqueId(),
                    caster.getUniqueId(),
                    kind().id(),
                    List.of(new Buffs.Hook.Immune()),
                    until));
        tools.fx().burst(kind(), Magic.chest(ally), 30, ally.getWidth());
      }
      Magic.potion(
          caster,
          PotionEffectType.SLOWNESS,
          settings.durationSeconds(),
          settings.slownessAmplifier());
      tools
          .lasting()
          .auras()
          .following(
              caster,
              new Auras.Aura(kind(), settings.radius(), SHIMMER, lasts),
              (owner, at, index) -> shimmer(shielded));
      tools.fx().sound(kind(), Magic.at(caster));
    });
  }

  /** Draws a bubble around each ally still shielded. */
  private void shimmer(List<UUID> shielded) {
    var now = tools.time().instant();
    for (var id : shielded) {
      if (tools.server().getEntity(id) instanceof LivingEntity ally
          && tools.state().buffs().has(id, kind().id(), now)) {
        var feet = ally.getLocation();
        var size = Math.max(1, ally.getWidth() + 0.4);
        for (var height = 0.3; height < ally.getHeight() + 0.3; height += 0.7) {
          tools.fx().ring(kind(), feet.clone().add(0, height, 0), size);
        }
        Location top = feet.clone().add(0, ally.getHeight() + 0.3, 0);
        tools.fx().burst(kind(), top, 3, 0.2);
      }
    }
  }
}
