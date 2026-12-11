package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Cone;
import com.shepherdjerred.thestorm.spells.domain.geometry.Knockback;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;

/** Shoves creatures and dropped items inside a forward cone. */
final class Gust implements Spell {

  private final SpellSettings.Push settings;
  private final Toolbox tools;

  Gust(SpellSettings.Push settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.GUST;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var start = Magic.vec(at).plus(Vec3.UP);
    var cone = new Cone(start, Vec3.facing(at.getYaw(), at.getPitch()), settings.radius(), 40);
    var creatures =
        tools.targets().inView(caster, settings.radius(), Targets.Mode.EFFECT).stream()
            .filter(target -> cone.contains(Magic.vec(Magic.chest(target))))
            .toList();
    var items =
        LooseTargets.nearby(
            tools,
            caster,
            settings.radius(),
            entity ->
                entity instanceof Item
                    && cone.contains(Magic.vec(entity.getLocation()))
                    && caster.hasLineOfSight(entity));
    return Result.ok(() -> {
      for (var target : tools.guard().creatures(caster, creatures).allowed()) {
        var push = Magic.vector(velocity(start, target));
        tools.harm().strike(caster, target, Harm.Blow.none().withVelocity(push));
      }
      for (var item : items) {
        item.setVelocity(Magic.vector(velocity(start, item)));
      }
      tools
          .fx()
          .line(
              kind(),
              at.clone().add(0, 1, 0),
              at.clone().add(Magic.vector(cone.axis().times(cone.range()))).add(0, 1, 0));
      tools.fx().cast(kind(), at);
    });
  }

  private Vec3 velocity(Vec3 start, Entity target) {
    return Knockback.away(
        start, Magic.vec(target.getLocation()), settings.strength(), settings.lift());
  }
}
