package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/**
 * Soul Link (IV): the caster binds their soul to the creature in sight. For a while, a share of the
 * damage the caster takes passes to it instead, dealt as the caster's magic, so claims and PvP
 * decide it like any spell. The link snaps as soon as the creature dies, strays out of reach or may
 * no longer be harmed by the caster. Passed damage never passes on again.
 */
final class SoulLink implements Spell {

  /** Four checks of the link a second. */
  private static final Duration PULSE = Duration.ofMillis(250);

  private final SpellSettings.SoulLink settings;
  private final Toolbox tools;

  SoulLink(SpellSettings.SoulLink settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SOULLINK;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creatureEffect(tools, caster, settings.range())
        .map(target -> {
          var lasts = Duration.ofSeconds(settings.durationSeconds());
          var bind =
              Harm.Blow.none()
                  .then(linked ->
                      tools
                          .state()
                          .buffs()
                          .grant(
                              new Buffs.Buff(
                                  caster.getUniqueId(),
                                  caster.getUniqueId(),
                                  kind().id(),
                                  List.of(
                                      new Buffs.Hook.Share(linked.getUniqueId(), settings.share())),
                                  tools.time().instant().plus(lasts))));
          return () -> {
            if (tools.harm().strike(caster, target, bind)) {
              tools
                  .lasting()
                  .auras()
                  .following(
                      caster,
                      new Auras.Aura(kind(), settings.tether(), PULSE, lasts),
                      (owner, at, index) -> hold(owner, at, target, index));
              tools.fx().line(kind(), Magic.chest(caster), Magic.chest(target));
              tools.fx().sound(kind(), target.getLocation());
            }
          };
        });
  }

  /** Keeps the link while it may hold, showing it once a second; snaps it otherwise. */
  private void hold(Player caster, Location at, LivingEntity linked, int index) {
    var holds =
        tools.state().buffs().has(caster.getUniqueId(), kind().id(), tools.time().instant())
            && linked.isValid()
            && linked.getWorld().equals(at.getWorld())
            && linked.getLocation().distance(at) <= settings.tether()
            && tools.targets().affectable(caster, linked, Targets.Mode.EFFECT)
            && tools.harm().denial(caster, linked).isEmpty();
    if (!holds) {
      tools.state().buffs().revoke(caster.getUniqueId(), kind().id());
      tools.lasting().auras().end(caster, kind());
      return;
    }
    if (index % 4 == 0) {
      tools.fx().line(kind(), Magic.chest(caster), Magic.chest(linked));
    }
  }
}
