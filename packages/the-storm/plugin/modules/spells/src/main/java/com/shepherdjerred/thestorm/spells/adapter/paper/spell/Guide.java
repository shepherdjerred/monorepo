package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Waypoints;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/** Shows a short, personal line of motes toward a fixed destination in the current world. */
record Guide(SpellKind kind, SpellSettings.Timed settings, Destination destination, Toolbox tools)
    implements Spell {

  private static final Duration PULSE = Duration.ofMillis(500);
  private static final double REACH = 5;
  private static final double STEP = 0.5;

  enum Destination {
    MARK,
    DEATH
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var wanted =
        switch (destination) {
          case MARK ->
              tools
                  .waypoints()
                  .of(caster.getUniqueId())
                  .flatMap(mark -> Waypoints.locate(tools.server(), mark));
          case DEATH -> Optional.ofNullable(caster.getLastDeathLocation());
        };
    var goal = wanted.filter(at -> caster.getWorld().equals(at.getWorld()));
    if (goal.isEmpty()) {
      return Result.err(
          CastProblem.noTarget(
              destination == Destination.MARK
                  ? SpellsCopy.targetMarkHere()
                  : SpellsCopy.targetLastDeathHere()));
    }
    return Result.ok(() -> {
      var at = Magic.at(caster);
      tools
          .lasting()
          .auras()
          .fixed(
              caster,
              at,
              new Auras.Aura(kind, REACH, PULSE, Duration.ofSeconds(settings.durationSeconds())),
              (owner, centre, index) -> point(owner, goal.get()));
      tools.fx().sound(kind, at);
    });
  }

  private void point(Player caster, Location goal) {
    var from = caster.getEyeLocation();
    var delta = goal.toVector().subtract(from.toVector());
    var distance = Math.min(REACH, delta.length());
    if (distance < STEP) {
      return;
    }
    var direction = delta.normalize();
    for (var along = STEP; along <= distance; along += STEP) {
      var mote = from.clone().add(direction.clone().multiply(along));
      caster.spawnParticle(tools.fx().particle(kind), mote, 1, 0, 0, 0, 0);
    }
  }
}
