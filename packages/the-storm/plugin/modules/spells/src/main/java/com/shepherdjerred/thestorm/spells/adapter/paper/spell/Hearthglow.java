package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocks;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SeasonalSpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Knockback;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.block.Block;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Hearthglow (II, Winter Vigil): summons a warm floating Vigil Wisp where the caster stands for a
 * while. Where the caster may build and the air is open, places a temporary {@code LIGHT} block
 * that reverts automatically; clears freezing and pulses brief Regeneration I for the caster and
 * allies within the warm circle, and gently pushes hostile monsters back.
 */
final class Hearthglow implements Spell {

  private static final Duration PULSE = Duration.ofSeconds(1);

  private static final int REGEN_AMPLIFIER = 0;

  private static final double WISP_HEIGHT = 1.4;

  private static final double PUSH_LIFT = 0.15;

  private final SeasonalSpellSettings.Hearthglow settings;
  private final Toolbox tools;

  Hearthglow(SeasonalSpellSettings.Hearthglow settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.HEARTHGLOW;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var centre = Magic.at(caster);
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    var light = lightSpot(caster);
    return Result.ok(() -> {
      light.ifPresent(block ->
          tools
              .blocks()
              .placePassable(
                  List.of(block),
                  Material.LIGHT.createBlockData(),
                  lasts,
                  new TemporaryBlocks.GuardedPlacement(
                      () -> Aim.mayPlace(tools, caster, List.of(block)), ignored -> {})));
      tools
          .lasting()
          .auras()
          .fixed(
              caster,
              centre,
              new Auras.Aura(kind(), settings.radius(), PULSE, lasts),
              (owner, at, index) -> glow(owner, at, index));
      tools.fx().cast(kind(), centre.clone().add(0, WISP_HEIGHT, 0));
    });
  }

  private Optional<Block> lightSpot(Player caster) {
    var head = caster.getEyeLocation().getBlock();
    var feet = head.getRelative(0, -1, 0);
    return tools.blocks().eligiblePassable(List.of(head, feet), Replaceability.Mode.AIR).stream()
        .filter(block ->
            tools.guard().denial(caster, ProtectedAction.BUILD, block.getLocation()).isEmpty())
        .findFirst();
  }

  private void glow(Player caster, Location centre, int index) {
    var world = centre.getWorld();
    var wisp = centre.clone().add(0, WISP_HEIGHT, 0);
    world.spawnParticle(Particle.FLAME, wisp, 8, 0.18, 0.22, 0.18, 0.01);
    world.spawnParticle(Particle.SOUL_FIRE_FLAME, wisp, 4, 0.12, 0.14, 0.12, 0.01);
    var radius = settings.radius();
    if (index % 2 == 0) {
      tools.fx().ring(kind(), centre, radius);
    }

    var allies = new HashSet<UUID>();
    var reach = radius + Magic.at(caster).distance(centre);
    for (var ally : tools.allies().around(caster, reach)) {
      if (ally.getLocation().distance(centre) > radius) {
        continue;
      }
      allies.add(ally.getUniqueId());
      ally.setFreezeTicks(0);
      Magic.potion(ally, PotionEffectType.REGENERATION, settings.regenSeconds(), REGEN_AMPLIFIER);
    }

    for (var creature :
        tools.lasting().auras().inside(caster, centre, radius, Targets.Mode.EFFECT)) {
      if (creature instanceof Enemy && !allies.contains(creature.getUniqueId())) {
        var push =
            Knockback.away(
                Magic.vec(centre),
                Magic.vec(creature.getLocation()),
                settings.pushStrength(),
                PUSH_LIFT);
        tools.harm().strike(caster, creature, Harm.Blow.none().withVelocity(Magic.vector(push)));
      }
    }
  }
}
