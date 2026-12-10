package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.control.ControlKind;
import com.shepherdjerred.thestorm.spells.domain.control.MobControls;
import com.shepherdjerred.thestorm.spells.domain.geometry.Steering;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Comparator;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.entity.Boss;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityTargetEvent;
import org.bukkit.event.entity.ExplosionPrimeEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.Vector;

/**
 * Takes over a mob for a while: {@link ControlKind#CALM} (it forgets its target and stands still),
 * {@link ControlKind#FLEE} (it runs from its caster) or {@link ControlKind#CHARM} (it fights other
 * hostile mobs and leaves its caster alone) or {@link ControlKind#FROZEN} (it is held in place,
 * immune and harmless). A control always ends with the mob restored: when its time runs out, when a
 * calmed mob is hurt, when the mob dies or its chunk unloads, when its caster leaves, and when the
 * plugin stops. A calm turns the mob's AI off, which the server saves with the mob, so the mob also
 * carries a marker; a mob that loads with the marker after a crash is woken.
 *
 * <p>Bosses, the configured immune mobs, scripted NPCs, Citizens bodies and mobs another plugin has
 * already switched off are never controlled. Callers land the control through {@link Harm#strike}
 * so it is checked against land protection like any other effect. Main thread only.
 */
public final class MobControl implements Listener {

  /** How far ahead a frightened mob runs, in blocks. */
  private static final double FLEE_DISTANCE = 10;

  private static final double FLEE_SPEED = 1.4;

  /** How far a charmed mob looks for another hostile mob to fight, in blocks. */
  private static final double CHARM_SEARCH = 12;

  private static final NamespacedKey PAUSED = new NamespacedKey("thestorm", "spell_paused_ai");

  private final MobControls controls = new MobControls();
  private final Targets targets;
  private final Guard guard;
  private final Server server;
  private final InstantSource time;

  public MobControl(Targets targets, Guard guard, Server server, InstantSource time) {
    this.targets = targets;
    this.guard = guard;
    this.server = server;
    this.time = time;
  }

  /**
   * True when a spell may control {@code mob}: alive, not a boss, immune mob, scripted NPC or
   * Citizens body, and not already switched off by something else.
   */
  public boolean controllable(Mob mob) {
    return mob.isValid()
        && !mob.isDead()
        && !(mob instanceof Boss)
        && !targets.isImmune(mob)
        && !mob.getScoreboardTags().contains("storm_scripted_npc")
        && !mob.hasMetadata("NPC")
        && (mob.isAware() || controls.of(mob.getUniqueId(), time.instant()).isPresent());
  }

  /** The control on {@code mob} now, if any. */
  public Optional<ControlKind> controlOf(Entity mob) {
    return controls.of(mob.getUniqueId(), time.instant()).map(MobControls.Control::kind);
  }

  /** Calms {@code mob} for {@code duration}: it drops its target and stands still. */
  public boolean calm(Player caster, Mob mob, Duration duration) {
    return start(caster, mob, ControlKind.CALM, duration);
  }

  /** Frightens {@code mob} for {@code duration}: it runs away from {@code caster}. */
  public boolean flee(Player caster, Mob mob, Duration duration) {
    return start(caster, mob, ControlKind.FLEE, duration);
  }

  /**
   * Charms {@code mob} for {@code duration}: it fights other hostile mobs, never {@code caster}.
   */
  public boolean charm(Player caster, Mob mob, Duration duration) {
    return start(caster, mob, ControlKind.CHARM, duration);
  }

  private boolean start(Player caster, Mob mob, ControlKind kind, Duration duration) {
    if (!controllable(mob)) {
      return false;
    }
    var now = time.instant();
    controls
        .start(
            new MobControls.Control(
                mob.getUniqueId(), kind, caster.getUniqueId(), now.plus(duration)))
        .ifPresent(previous -> restore(mob, previous.kind()));
    mob.setTarget(null);
    if (kind.stopsFuse() && mob instanceof Creeper creeper) {
      creeper.setIgnited(false);
    }
    if (kind.pausesAi()) {
      mob.getPersistentDataContainer().set(PAUSED, PersistentDataType.BYTE, (byte) 1);
      mob.setAware(false);
    }
    // Spells batch 5
    if (kind.holdsStill()) {
      hold(mob);
    }
    return true;
  }

  /** Ends expired controls and keeps frightened mobs running and charmed mobs fighting. */
  void tick() {
    var now = time.instant();
    controls.expire(now).forEach(this::restore);
    for (var control : controls.all()) {
      var mob = mob(control);
      var caster = server.getPlayer(control.caster());
      if (mob.isEmpty() || caster == null || !mob.get().getWorld().equals(caster.getWorld())) {
        controls.release(control.mob());
        restore(control);
        continue;
      }
      switch (control.kind()) {
        case FLEE -> run(mob.get(), caster);
        case CHARM -> fight(mob.get(), caster);
        case CALM -> {}
        // Spells batch 5
        case FROZEN -> mob.get().setVelocity(new Vector());
      }
    }
  }

  /** Restores every controlled mob, at shutdown. */
  void releaseAll() {
    controls.releaseAll().forEach(this::restore);
  }

  private void run(Mob mob, Player caster) {
    var at = mob.getLocation();
    Entity body = caster;
    var threat = body.getLocation();
    var away =
        Steering.awayFrom(
            new Vec3(threat.getX(), threat.getY(), threat.getZ()),
            new Vec3(at.getX(), at.getY(), at.getZ()),
            FLEE_DISTANCE);
    mob.setTarget(null);
    mob.getPathfinder()
        .moveTo(new Location(at.getWorld(), away.x(), at.getY(), away.z()), FLEE_SPEED);
  }

  private void fight(Mob mob, Player caster) {
    var current = mob.getTarget();
    if (current != null && current.isValid() && !current.isDead() && current instanceof Enemy) {
      return;
    }
    var at = mob.getLocation();
    mob
        .getWorld()
        .getNearbyEntitiesByType(
            Mob.class,
            at,
            CHARM_SEARCH,
            other ->
                !other.equals(mob)
                    && other instanceof Enemy
                    && targets.affectable(caster, other)
                    && guard.harmDenial(caster, other).isEmpty())
        .stream()
        .min(Comparator.comparingDouble(other -> other.getLocation().distanceSquared(at)))
        .ifPresentOrElse(mob::setTarget, () -> mob.setTarget(null));
  }

  private Optional<Mob> mob(MobControls.Control control) {
    return server.getEntity(control.mob()) instanceof Mob mob && mob.isValid()
        ? Optional.of(mob)
        : Optional.empty();
  }

  private void restore(MobControls.Control control) {
    mob(control).ifPresent(mob -> restore(mob, control.kind()));
  }

  private static void restore(Mob mob, ControlKind kind) {
    mob.setTarget(null);
    if (kind.pausesAi()) {
      wake(mob);
    }
    // Spells batch 5
    if (kind.holdsStill()) {
      thaw(mob);
    }
  }

  private static void wake(Mob mob) {
    mob.getPersistentDataContainer().remove(PAUSED);
    mob.setAware(true);
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onTarget(EntityTargetEvent event) {
    var target = event.getTarget();
    if (target == null || controls.isEmpty()) {
      return;
    }
    controls
        .of(event.getEntity().getUniqueId(), time.instant())
        .filter(
            control -> control.kind().refusesTarget(target.getUniqueId().equals(control.caster())))
        .ifPresent(control -> event.setCancelled(true));
  }

  /** A calmed mob wakes when it is hurt. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onHurt(EntityDamageEvent event) {
    if (controls.isEmpty() || !(event.getEntity() instanceof Mob mob)) {
      return;
    }
    controls
        .of(mob.getUniqueId(), time.instant())
        .filter(control -> control.kind().endsWhenHurt())
        .flatMap(control -> controls.release(control.mob()))
        .ifPresent(control -> restore(mob, control.kind()));
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onPrime(ExplosionPrimeEvent event) {
    if (event.getEntity() instanceof Creeper creeper
        && controlOf(creeper).filter(ControlKind::stopsFuse).isPresent()) {
      event.setCancelled(true);
    }
  }

  @EventHandler
  void onDeath(EntityDeathEvent event) {
    controls.release(event.getEntity().getUniqueId());
  }

  /** The mob is saved as it was before the spell. */
  @EventHandler
  void onUnload(EntitiesUnloadEvent event) {
    for (var entity : event.getEntities()) {
      if (entity instanceof Mob mob) {
        controls.release(mob.getUniqueId()).ifPresent(control -> restore(mob, control.kind()));
      }
    }
  }

  /** Wakes mobs a crash saved while calmed. */
  @EventHandler
  void onLoad(EntitiesLoadEvent event) {
    for (var entity : event.getEntities()) {
      if (entity instanceof Mob mob
          && mob.getPersistentDataContainer().has(PAUSED, PersistentDataType.BYTE)
          && controls.of(mob.getUniqueId(), time.instant()).isEmpty()) {
        wake(mob);
      }
      // Spells batch 5
      if (entity instanceof Mob mob
          && mob.getPersistentDataContainer().has(HELD_GRAVITY, PersistentDataType.BYTE)
          && controls.of(mob.getUniqueId(), time.instant()).isEmpty()) {
        thaw(mob);
      }
    }
  }

  @EventHandler
  void onQuit(PlayerQuitEvent event) {
    controls.releaseCaster(event.getPlayer().getUniqueId()).forEach(this::restore);
  }

  // Spells batch 5

  /**
   * Marks a frozen mob's gravity: {@code 1} when it had gravity before the freeze, {@code 0} when
   * it had none. A mob that loads with the marker and no running freeze (a crash saved it frozen)
   * gets its gravity back, and its AI through {@link #PAUSED}.
   */
  private static final NamespacedKey HELD_GRAVITY =
      new NamespacedKey("thestorm", "spell_held_gravity");

  /**
   * Freezes {@code mob} for {@code duration}: its AI and gravity are off, it stands still, it may
   * not target anyone, and it neither takes nor deals damage (the world's void and {@code /kill}
   * still reach it). It is restored like every control: on expiry, death, chunk unload, its caster
   * leaving, plugin stop and, after a crash, when it loads.
   */
  public boolean freeze(Player caster, Mob mob, Duration duration) {
    return start(caster, mob, ControlKind.FROZEN, duration);
  }

  private static void hold(Mob mob) {
    var container = mob.getPersistentDataContainer();
    if (!container.has(HELD_GRAVITY, PersistentDataType.BYTE)) {
      container.set(HELD_GRAVITY, PersistentDataType.BYTE, mob.hasGravity() ? (byte) 1 : (byte) 0);
    }
    mob.setGravity(false);
    mob.setVelocity(new Vector());
  }

  private static void thaw(Mob mob) {
    var container = mob.getPersistentDataContainer();
    var gravity = container.get(HELD_GRAVITY, PersistentDataType.BYTE);
    container.remove(HELD_GRAVITY);
    mob.setGravity(gravity == null || gravity != 0);
  }

  /** A frozen mob takes no damage and deals none, except from the void and {@code /kill}. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onFrozenDamage(EntityDamageEvent event) {
    if (controls.isEmpty() || Unblockable.bypasses(event.getCause())) {
      return;
    }
    var now = time.instant();
    var victimFrozen = frozen(event.getEntity(), now);
    var attackerFrozen =
        event instanceof EntityDamageByEntityEvent byEntity && frozen(byEntity.getDamager(), now);
    if (victimFrozen || attackerFrozen) {
      event.setCancelled(true);
    }
  }

  private boolean frozen(Entity entity, Instant now) {
    return controls
        .of(entity.getUniqueId(), now)
        .filter(control -> control.kind().holdsStill())
        .isPresent();
  }
}
