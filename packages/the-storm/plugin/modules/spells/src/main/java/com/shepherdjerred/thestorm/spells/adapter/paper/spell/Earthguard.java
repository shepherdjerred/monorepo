package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Summons;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import java.util.Comparator;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.IronGolem;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;

/**
 * Earthguard (IV): an iron golem rises beside the caster and guards them for a while: it follows
 * them and fights the hostile monsters around them that they may harm. It is a summon ({@link
 * Summons}): it never attacks the caster, their allies or a protected creature, drops nothing when
 * it dies, cannot be leashed, and vanishes when its time is up or its caster leaves.
 */
final class Earthguard implements Spell {

  /** Beyond this many guard radii from the caster, the golem steps back to them at once. */
  private static final double LOST = 3;

  private static final double WALK_SPEED = 1.0;

  private final SpellSettings.Guardian settings;
  private final Toolbox tools;

  Earthguard(SpellSettings.Guardian settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.EARTHGUARD;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var spec =
        new Summons.Spec<>(
            kind(),
            IronGolem.class,
            Duration.ofSeconds(settings.durationSeconds()),
            1,
            Summons.Hurt.FIGHTS,
            0,
            golem -> golem.setPlayerCreated(true),
            this::guard);
    return Result.ok(
        new Effect() {
          @Override
          public void beforeCommit(Runnable commit, Runnable failed) {
            (tools.summons().summon(caster, at, spec).isPresent() ? commit : failed).run();
          }

          @Override
          public void apply() {
            tools.fx().cast(kind(), at);
          }
        });
  }

  /** Keeps the golem near its caster and on the nearest hostile monster threatening them. */
  private void guard(Player caster, Entity summon) {
    if (!(summon instanceof IronGolem golem)) {
      return;
    }
    var home = Magic.at(caster);
    var distance = golem.getLocation().distance(home);
    if (distance > settings.guardRadius() * LOST) {
      golem.teleport(home);
      return;
    }
    var current = golem.getTarget();
    if (current == null || !current.isValid() || current.isDead()) {
      golem
          .getWorld()
          .getNearbyEntitiesByType(
              Mob.class,
              home,
              settings.guardRadius(),
              mob -> mob instanceof Enemy && tools.summons().mayAttack(caster, mob))
          .stream()
          .min(Comparator.comparingDouble(mob -> mob.getLocation().distanceSquared(home)))
          .ifPresentOrElse(
              golem::setTarget,
              () -> {
                if (distance > settings.guardRadius() / 2) {
                  golem.getPathfinder().moveTo(home, WALK_SPEED);
                }
              });
    } else if (!tools.summons().mayAttack(caster, current)) {
      golem.setTarget(null);
    }
  }
}
