package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import com.shepherdjerred.thestorm.spells.domain.lasting.Tethers;
import java.time.Duration;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.util.Vector;

/**
 * Chains a creature to a spot for a while (Tether): each tick, a creature that has strayed past its
 * leash is yanked back. Every yank is a blow from the caster through {@link Harm}, so the guard and
 * PvP decide it as it lands; a yank the guard refuses (the creature ran into a claim) breaks the
 * chain. The chain also breaks when it runs out, when the creature gets too far or into another
 * world (a pearl, a teleport), when either of them leaves or dies, when the caster is silenced or
 * in a sealed world, and at shutdown. Nothing is saved: a crash simply drops every chain. Main
 * thread only.
 */
public final class TetherTimer implements Listener {

  /** How often (in ticks) the chain is drawn. */
  private static final int DRAW_EVERY = 5;

  /**
   * How a spell chains a creature.
   *
   * @param kind the spell, for its effects
   * @param leash how far the creature may stray, in blocks
   * @param strength the hardest a yank pulls, in blocks per tick
   * @param lasts how long the chain holds
   */
  public record Leash(SpellKind kind, double leash, double strength, Duration lasts) {}

  private final Tethers tethers = new Tethers();
  private final Lasting.Parts parts;
  private int ticks;

  TetherTimer(Lasting.Parts parts) {
    this.parts = parts;
  }

  /** Chains {@code holder} to {@code anchor} for {@code caster}, replacing any chain it wears. */
  public void bind(Player caster, LivingEntity holder, Location anchor, Leash leash) {
    tethers.bind(
        new Tethers.Tether(
            holder.getUniqueId(),
            caster.getUniqueId(),
            leash.kind().id(),
            anchor.getWorld().getKey().asString(),
            vec(anchor),
            leash.leash(),
            leash.strength(),
            parts.time().instant().plus(leash.lasts())));
  }

  /** True while {@code holder} is chained. */
  public boolean bound(Entity holder) {
    return tethers.of(holder.getUniqueId(), parts.time().instant()).isPresent();
  }

  /** Drops chains that ran out or whose caster may no longer hold them, and yanks strays back. */
  void tick() {
    var now = parts.time().instant();
    tethers.expire(now);
    ticks++;
    for (var tether : tethers.all()) {
      var caster = parts.server().getPlayer(tether.caster());
      var holder = holder(tether);
      if (caster == null || holder.isEmpty() || !parts.mayKeepCasting(caster, now)) {
        tethers.release(tether.holder());
        continue;
      }
      var creature = holder.get();
      var at = creature.getLocation();
      switch (Tethers.yank(tether, at.getWorld().getKey().asString(), vec(at))) {
        case Tethers.Yank.Slack() -> {}
        case Tethers.Yank.Snap() -> {
          tethers.release(tether.holder());
          effects(tether).ifPresent(kind -> parts.fx().burst(kind, at, 16, 0.4));
        }
        case Tethers.Yank.Pull(var velocity) -> {
          var pull =
              Harm.Blow.none().withVelocity(new Vector(velocity.x(), velocity.y(), velocity.z()));
          if (!parts.harm().of(tether.spell()).strike(caster, creature, pull)) {
            tethers.release(tether.holder());
          }
        }
      }
      if (ticks % DRAW_EVERY == 0) {
        draw(tether, creature);
      }
    }
  }

  private void draw(Tethers.Tether tether, LivingEntity creature) {
    var anchor = tether.anchor();
    var world = creature.getWorld();
    effects(tether)
        .ifPresent(kind ->
            parts
                .fx()
                .line(
                    kind,
                    new Location(world, anchor.x(), anchor.y() + 0.5, anchor.z()),
                    creature.getLocation().add(0, creature.getHeight() / 2, 0)));
  }

  private static Optional<SpellKind> effects(Tethers.Tether tether) {
    return SpellKind.byId(tether.spell());
  }

  private Optional<LivingEntity> holder(Tethers.Tether tether) {
    return parts.server().getEntity(tether.holder()) instanceof LivingEntity living
            && living.isValid()
            && !living.isDead()
        ? Optional.of(living)
        : Optional.empty();
  }

  /** Drops every chain, at shutdown. */
  void endAll() {
    tethers.releaseAll();
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    var id = event.getPlayer().getUniqueId();
    tethers.release(id);
    tethers.releaseCaster(id);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onDeath(EntityDeathEvent event) {
    var id = event.getEntity().getUniqueId();
    tethers.release(id);
    tethers.releaseCaster(id);
  }

  private static Vec3 vec(Location at) {
    return new Vec3(at.getX(), at.getY(), at.getZ());
  }
}
