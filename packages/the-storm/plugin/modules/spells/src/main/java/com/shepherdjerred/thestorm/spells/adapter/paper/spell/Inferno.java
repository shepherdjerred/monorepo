package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocks;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Rings;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;

/**
 * Inferno (V): a ring of temporary magma rises around the caster, wreathed in roaring flame, and
 * stays for a while; every creature the caster may harm that crosses it is set alight. The flames
 * are particles and the burning is the spell's own: no fire block is placed and nothing spreads.
 * The magma goes only where the caster may build, and reverts on time.
 */
final class Inferno implements Spell {

  /** Four pulses a second, so nobody slips through the ring between them. */
  private static final Duration PULSE = Duration.ofMillis(250);

  /** How far either side of the ring counts as crossing it, in blocks. */
  private static final double BAND = 1.5;

  private final SpellSettings.Inferno settings;
  private final Toolbox tools;
  private final Material material;

  Inferno(SpellSettings.Inferno settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
    this.material =
        PaperNames.solid(settings.material())
            .orElseThrow(
                () -> new IllegalStateException("inferno material " + settings.material()));
  }

  @Override
  public SpellKind kind() {
    return SpellKind.INFERNO;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var feet = Magic.at(caster).getBlock();
    var centre = feet.getLocation().add(0.5, 0, 0.5);
    var ring = Aim.blocks(feet.getWorld(), Rings.circle(Aim.pos(feet), settings.radius()));
    return Aim.buildable(tools, caster, ring, Replaceability.Mode.OPEN_SPACE)
        .map(blocks -> kindle(caster, blocks, centre));
  }

  private Effect kindle(Player caster, List<Block> blocks, Location centre) {
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        tools
            .blocks()
            .place(
                blocks,
                material.createBlockData(),
                lasts,
                new TemporaryBlocks.GuardedPlacement(
                    () -> Aim.mayPlace(tools, caster, blocks),
                    saved -> (saved ? commit : failed).run()));
      }

      @Override
      public void apply() {
        tools
            .lasting()
            .auras()
            .fixed(
                caster,
                centre,
                new Auras.Aura(kind(), settings.radius() + BAND, PULSE, lasts),
                Inferno.this::roar);
        tools.fx().cast(kind(), centre);
      }
    };
  }

  private void roar(Player caster, Location centre, int index) {
    var radius = settings.radius();
    tools.fx().ring(kind(), centre.clone().add(0, 1.2, 0), radius);
    tools.fx().ring(kind(), centre.clone().add(0, 2.2, 0), radius);
    if (index % 4 == 0) {
      var spread = radius / 2.0;
      centre
          .getWorld()
          .spawnParticle(Particle.LAVA, centre.clone().add(0, 1, 0), 12, spread, 0.3, spread, 0);
      tools.fx().sound(kind(), centre);
    }
    var band = new Rings.Band(radius - BAND, radius + BAND);
    var burn = Harm.Blow.none().withFire(Magic.ticks(settings.fireSeconds()));
    for (var creature :
        tools.lasting().auras().inside(caster, centre, radius + BAND, Targets.Mode.DAMAGE)) {
      if (band.contains(Magic.vec(centre), Magic.vec(creature.getLocation()))) {
        tools.harm().strike(caster, creature, burn);
      }
    }
  }
}
