package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.entity.Player;

/**
 * Wyrmfire (V): the caster exhales dragon's breath. It hangs in a cloud filling the space in front
 * of them for a while, hurting every creature inside that the caster may harm. Unlike a vanilla
 * breath cloud, each pulse asks the guard first, so it spares claims and players with PvP off.
 */
final class Wyrmfire implements Spell {

  private static final Duration PULSE = Duration.ofSeconds(1);

  /** The breath's streams fanning out from the caster's mouth. */
  private static final double[] FAN = {-0.5, -0.25, 0, 0.25, 0.5};

  /** A dragon breath particle's power. */
  private static final float BREATH_POWER = 1.0f;

  private final SpellSettings.Wyrmfire settings;
  private final Toolbox tools;

  Wyrmfire(SpellSettings.Wyrmfire settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.WYRMFIRE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var mouth = caster.getEyeLocation();
    var facing = Vec3.facing(mouth.getYaw(), mouth.getPitch());
    var centre = mouth.clone().add(Magic.vector(facing.times(settings.range() / 2)));
    return Result.ok(() -> {
      exhale(mouth, facing);
      tools
          .lasting()
          .auras()
          .cloud(
              caster,
              centre,
              new Auras.Aura(
                  kind(), settings.radius(), PULSE, Duration.ofSeconds(settings.durationSeconds())),
              Harm.Blow.none().withDamage(settings.damage()));
      tools.fx().sound(kind(), mouth);
    });
  }

  /** Streams of breath fanning out from the caster's mouth to the end of the cone. */
  private void exhale(Location mouth, Vec3 facing) {
    var side = new Vec3(-facing.z(), 0, facing.x()).normalized();
    var world = mouth.getWorld();
    var steps = (int) Math.ceil(settings.range() * 2);
    for (var spread : FAN) {
      var heading = facing.plus(side.times(spread)).normalized();
      for (var step = 1; step <= steps; step++) {
        var point = Magic.vec(mouth).plus(heading.times(step / 2.0));
        world.spawnParticle(
            Particle.DRAGON_BREATH,
            new Location(world, point.x(), point.y(), point.z()),
            2,
            0.1,
            0.1,
            0.1,
            0.01,
            BREATH_POWER);
      }
    }
  }
}
