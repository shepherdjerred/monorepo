package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SeasonalSpellSettings;
import java.time.Duration;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Snowglobe (II, Winter Vigil): surrounds where the caster stands with a shimmering snowy dome of
 * falling snowflakes for a while. Hostile monsters inside are chilled with Slowness, while the
 * caster and allies inside are cleared of fire and freezing and receive brief Regeneration I.
 * Changes no blocks, so it is safe inside protected regions and Spawn.
 */
final class Snowglobe implements Spell {

  private static final Duration PULSE = Duration.ofSeconds(1);

  /** Slowness outlasts each pulse slightly so it does not flicker while a monster stays inside. */
  private static final int CHILL_SECONDS = 2;

  private static final int REGEN_AMPLIFIER = 0;

  /** Elevation angles for the dome's horizontal snowflake rings. */
  private static final double[] DOME_ANGLES = {0, Math.PI / 7, Math.PI * 2 / 7, Math.PI * 3 / 7};

  private final SeasonalSpellSettings.Snowglobe settings;
  private final Toolbox tools;

  Snowglobe(SeasonalSpellSettings.Snowglobe settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SNOWGLOBE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var centre = Magic.at(caster);
    return Result.ok(() -> {
      var blessed = new HashSet<UUID>();
      tools
          .lasting()
          .auras()
          .fixed(
              caster,
              centre,
              new Auras.Aura(
                  kind(), settings.radius(), PULSE, Duration.ofSeconds(settings.durationSeconds())),
              (owner, at, index) -> swirl(owner, at, blessed));
      tools.fx().cast(kind(), centre);
    });
  }

  private void swirl(Player caster, Location centre, Set<UUID> blessed) {
    var radius = settings.radius();
    for (var angle : DOME_ANGLES) {
      var ringRadius = Math.max(0.5, radius * Math.cos(angle));
      var height = radius * Math.sin(angle);
      tools.fx().ring(kind(), centre.clone().add(0, height, 0), ringRadius);
    }
    centre
        .getWorld()
        .spawnParticle(
            Particle.SNOWFLAKE,
            centre.clone().add(0, radius * 0.5, 0),
            (int) Math.ceil(radius * 6),
            radius * 0.45,
            radius * 0.3,
            radius * 0.45,
            0.01);

    var allies = new HashSet<UUID>();
    var reach = radius + Magic.at(caster).distance(centre);
    for (var ally : tools.allies().around(caster, reach)) {
      if (ally.getLocation().distance(centre) > radius) {
        continue;
      }
      allies.add(ally.getUniqueId());
      ally.setFireTicks(0);
      ally.setFreezeTicks(0);
      if (blessed.add(ally.getUniqueId())) {
        Magic.potion(ally, PotionEffectType.REGENERATION, settings.regenSeconds(), REGEN_AMPLIFIER);
      }
    }

    var chill =
        Harm.Blow.none()
            .withPotion(
                PotionEffectType.SLOWNESS,
                Magic.ticks(CHILL_SECONDS),
                settings.slownessAmplifier());
    for (var creature :
        tools.lasting().auras().inside(caster, centre, radius, Targets.Mode.EFFECT)) {
      if (creature instanceof Enemy && !allies.contains(creature.getUniqueId())) {
        tools.harm().strike(caster, creature, chill);
      }
    }
  }
}
