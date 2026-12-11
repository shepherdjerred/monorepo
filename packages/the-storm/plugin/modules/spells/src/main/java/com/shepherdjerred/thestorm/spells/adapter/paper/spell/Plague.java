package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import com.shepherdjerred.thestorm.spells.domain.lasting.Outbreak;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Plague (IV): withering rot takes the creature in sight. Each time it ticks, it jumps from every
 * creature still withering to the nearest one within reach that has not had it, until it has had
 * its limit of hosts ({@link Outbreak}). Every jump lands as the caster's spell, so the caster's
 * allies, claims and PvP rules stop it; it stops spreading when the caster leaves or dies.
 */
final class Plague implements Spell {

  /** How often Wither I deals its damage, and so how often the rot jumps. */
  private static final Duration TICK = Duration.ofSeconds(2);

  private final SpellSettings.Plague settings;
  private final Toolbox tools;

  Plague(SpellSettings.Plague settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.PLAGUE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creatureEffect(tools, caster, settings.range())
        .map(first -> () -> infect(caster, first));
  }

  private void infect(Player caster, LivingEntity first) {
    if (!tools.harm().strike(caster, first, rot(settings.durationSeconds()))) {
      return;
    }
    tools.fx().line(kind(), caster.getEyeLocation(), Magic.chest(first));
    tools.fx().sound(kind(), first.getLocation());
    var outbreak = new Outbreak(first.getUniqueId(), settings.maxHosts(), settings.spreadRadius());
    var hosts = new HashMap<UUID, LivingEntity>();
    hosts.put(first.getUniqueId(), first);
    tools
        .lasting()
        .auras()
        .following(
            caster,
            new Auras.Aura(
                kind(),
                settings.spreadRadius(),
                TICK,
                Duration.ofSeconds(settings.durationSeconds())),
            (owner, at, index) -> spread(owner, outbreak, hosts, index));
  }

  private Harm.Blow rot(int seconds) {
    return Harm.Blow.none()
        .withPotion(PotionEffectType.WITHER, Magic.ticks(seconds), settings.amplifier());
  }

  private void spread(Player caster, Outbreak outbreak, Map<UUID, LivingEntity> hosts, int index) {
    if (index == 0 || outbreak.full()) {
      return;
    }
    var carriers = new LinkedHashMap<UUID, Vec3>();
    var candidates = new ArrayList<Outbreak.Candidate>();
    var near = new HashMap<UUID, LivingEntity>();
    for (var host : hosts.values()) {
      if (!host.isValid() || !host.hasPotionEffect(PotionEffectType.WITHER)) {
        continue;
      }
      carriers.put(host.getUniqueId(), Magic.vec(host.getLocation()));
      for (var creature : catchable(caster, host.getLocation(), outbreak.reach())) {
        near.put(creature.getUniqueId(), creature);
        candidates.add(
            new Outbreak.Candidate(creature.getUniqueId(), Magic.vec(creature.getLocation())));
      }
    }
    var remaining = Math.max(1, settings.durationSeconds() - index * (int) TICK.toSeconds());
    for (var id : outbreak.spread(carriers, List.copyOf(candidates))) {
      var caught = near.get(id);
      if (caught != null && tools.harm().strike(caster, caught, rot(remaining))) {
        hosts.put(id, caught);
        tools.fx().burst(kind(), Magic.chest(caught), 16, 0.4);
      }
    }
  }

  /** Creatures within {@code reach} of {@code at} the caster's spell may afflict, allies aside. */
  private List<LivingEntity> catchable(Player caster, Location at, double reach) {
    return tools.lasting().auras().inside(caster, at, reach, Targets.Mode.EFFECT).stream()
        .filter(creature -> !tools.allies().includes(caster, creature))
        .toList();
  }
}
