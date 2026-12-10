package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Pull;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;

/**
 * Gravity Well (III): for a few seconds, a point where the caster looks drags in every creature the
 * caster may affect and every dropped item lying where the caster may build, so loot is never
 * pulled out of someone else's claim.
 */
final class GravityWell implements Spell {

  /** Five pulses a second, so the drag is smooth. */
  private static final Duration PULSE = Duration.ofMillis(200);

  private final SpellSettings.Vortex settings;
  private final Toolbox tools;

  GravityWell(SpellSettings.Vortex settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.GRAVITYWELL;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Sights.point(tools, caster, settings.range())
        .map(point -> point.clone().add(0, 1, 0))
        .map(centre ->
            () -> {
              tools
                  .lasting()
                  .auras()
                  .fixed(
                      caster,
                      centre,
                      new Auras.Aura(
                          kind(),
                          settings.radius(),
                          PULSE,
                          Duration.ofSeconds(settings.durationSeconds())),
                      (owner, at, index) -> drag(owner, at));
              tools.fx().sound(kind(), centre);
            });
  }

  private void drag(Player caster, Location centre) {
    var strength = settings.strength();
    var well = Magic.vec(centre);
    tools.fx().burst(kind(), centre, 6, 0.3);
    for (var creature :
        tools.lasting().auras().inside(caster, centre, settings.radius(), Targets.Mode.EFFECT)) {
      var pull = Pull.toward(well, Magic.vec(Magic.chest(creature)), strength);
      tools.harm().strike(caster, creature, Harm.Blow.none().withVelocity(Magic.vector(pull)));
    }
    for (var item :
        centre.getWorld().getNearbyEntitiesByType(Item.class, centre, settings.radius())) {
      if (tools.guard().denial(caster, ProtectedAction.BUILD, item.getLocation()).isEmpty()) {
        item.setVelocity(Magic.vector(Pull.toward(well, Magic.vec(item.getLocation()), strength)));
      }
    }
  }
}
