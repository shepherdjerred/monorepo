package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.summon.Retinue;
import java.time.Duration;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Bee;
import org.bukkit.entity.Breedable;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityBreedEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityEnterBlockEvent;
import org.bukkit.event.entity.EntityMountEvent;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.EntityPortalEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.entity.EntityTransformEvent;
import org.bukkit.event.entity.PlayerLeashEntityEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.bukkit.persistence.PersistentDataType;

/**
 * Temporary summons: decoys, a projected spirit's body, a turret, bees and a guardian golem that a
 * spell raises for its caster ({@link Retinue}). A summon belongs to its caster and is only ever
 * their tool:
 *
 * <ul>
 *   <li>it never drops loot or experience, cannot be leashed, traded with, ridden, bred, named,
 *       sheared or picked up, never picks anything up, changes no block, enters no hive or portal
 *       and never transforms;
 *   <li>it is not saved with its chunk, and carries a marker so one a crash left behind is removed
 *       when its chunk loads;
 *   <li>it vanishes when its time is up, when its caster leaves, dies or changes worlds, when it
 *       and its caster are in different worlds, when its chunk unloads and when the plugin stops;
 *   <li>it never attacks or targets its caster, their allies ({@link Allies}) or their other
 *       summons, and anything it hits is checked as if the caster struck it ({@link
 *       Guard#harmDenial}), so claims and PvP rules hold;
 *   <li>a luring summon (a decoy) draws hostile monsters that would target its caster.
 * </ul>
 *
 * <p>A caster keeps at most a spell's own cap of its summons and {@link Retinue#MAX_PER_CASTER} in
 * all; summoning more dismisses the oldest. Main thread only.
 */
public final class Summons implements Listener {

  private static final NamespacedKey MARKER = new NamespacedKey("thestorm", Retinue.MARKER);

  /** What a summon does every ticker step, four times a second. */
  @FunctionalInterface
  public interface Behaviour {

    /** One step of {@code summon}, whose {@code caster} is online in the same world. */
    void step(Player caster, Entity summon);

    /** A summon that does nothing by itself. */
    static Behaviour none() {
      return (caster, summon) -> {};
    }
  }

  /** What happens when something hurts a summon. */
  public enum Hurt {
    /** It takes the hit like any creature and dies like one, dropping nothing (a golem). */
    FIGHTS,
    /**
     * The hit is cancelled and the summon vanishes (a decoy, a spirit's body); falls are not hits.
     */
    VANISHES,
    /** The hit is cancelled (a turret). */
    IGNORES
  }

  /**
   * How to summon one entity.
   *
   * @param kind the spell
   * @param type the entity to spawn
   * @param lasts how long it stays
   * @param cap how many of this spell's summons its caster may keep
   * @param hurt what a hit does to it
   * @param lure how far it draws hostile monsters that would target its caster; 0 for none
   * @param setup dresses the entity before it enters the world
   * @param behaviour what it does every step
   */
  public record Spec<T extends Entity>(
      SpellKind kind,
      Class<T> type,
      Duration lasts,
      int cap,
      Hurt hurt,
      double lure,
      Consumer<? super T> setup,
      Behaviour behaviour) {}

  private final Retinue retinue = new Retinue();
  private final Map<UUID, Entity> entities = new HashMap<>();
  private final Map<UUID, Spec<?>> specs = new HashMap<>();
  private final Targets targets;
  private final Guard guard;
  private final Allies allies;
  private final Fx fx;
  private final ServerClock clock;

  /** Summons that check targets and protection as the lasting spells' {@code parts} do. */
  Summons(Lasting.Parts parts, Allies allies) {
    this.targets = parts.targets();
    this.guard = parts.guard();
    this.allies = allies;
    this.fx = parts.fx();
    this.clock = new ServerClock(parts.server(), parts.time());
  }

  /**
   * Summons {@code spec}'s entity at {@code at} for {@code caster}, dismissing their oldest summons
   * past the caps. Empty when another plugin stopped the spawn.
   */
  public <T extends Entity> Optional<T> summon(Player caster, Location at, Spec<T> spec) {
    var entity = at.getWorld().spawn(at, spec.type(), spawned -> prepare(caster, spawned, spec));
    if (!entity.isValid()) {
      entity.remove();
      return Optional.empty();
    }
    var id = entity.getUniqueId();
    entities.put(id, entity);
    specs.put(id, spec);
    retinue
        .admit(
            new Retinue.Summon(
                id,
                caster.getUniqueId(),
                spec.kind().id(),
                clock.time().instant().plus(spec.lasts())),
            spec.cap())
        .forEach(this::vanish);
    return Optional.of(entity);
  }

  private static <T extends Entity> void prepare(Player caster, T entity, Spec<T> spec) {
    entity.setPersistent(false);
    entity
        .getPersistentDataContainer()
        .set(MARKER, PersistentDataType.STRING, caster.getUniqueId().toString());
    if (entity instanceof Breedable young) {
      young.setBreed(false);
    }
    if (entity instanceof Bee bee) {
      bee.setCannotEnterHiveTicks(Integer.MAX_VALUE);
    }
    spec.setup().accept(entity);
  }

  /** True while {@code entity} is a summon. */
  public boolean isSummon(Entity entity) {
    return retinue.of(entity.getUniqueId()).isPresent();
  }

  /** True while the summon {@code entity} still stands. */
  public boolean alive(UUID entity) {
    var summoned = entities.get(entity);
    return retinue.of(entity).isPresent() && summoned != null && summoned.isValid();
  }

  /** {@code caster}'s summons from {@code kind} still standing, oldest first. */
  public List<Entity> of(Player caster, SpellKind kind) {
    return retinue.ownedBy(caster.getUniqueId(), kind.id()).stream()
        .map(summon -> entities.get(summon.entity()))
        .filter(entity -> entity != null && entity.isValid())
        .toList();
  }

  /** Removes the summon {@code entity}. */
  public void dismiss(UUID entity) {
    retinue.release(entity).ifPresent(this::vanish);
  }

  /** True when {@code target} is {@code caster}, an ally of theirs or another of their summons. */
  public boolean friendly(Player caster, LivingEntity target) {
    return allies.includes(caster, target)
        || retinue
            .of(target.getUniqueId())
            .map(summon -> summon.caster().equals(caster.getUniqueId()))
            .orElse(false);
  }

  /**
   * True when {@code caster}'s summon may attack {@code victim}: not friendly, a creature spells
   * may hurt, and one the caster may harm where it stands.
   */
  public boolean mayAttack(Player caster, LivingEntity victim) {
    return !friendly(caster, victim)
        && targets.affectable(caster, victim)
        && guard.harmDenial(caster, victim).isEmpty();
  }

  /** Removes summons whose time is up or whose caster is gone, then steps the rest. */
  void tick() {
    if (retinue.isEmpty()) {
      return;
    }
    retinue.expire(clock.time().instant()).forEach(this::vanish);
    for (var summon : retinue.all()) {
      var entity = entities.get(summon.entity());
      var caster = clock.server().getPlayer(summon.caster());
      var spec = specs.get(summon.entity());
      if (entity == null
          || spec == null
          || !entity.isValid()
          || caster == null
          || guard.duels().participating(caster.getUniqueId())
          || !entity.getWorld().equals(caster.getWorld())) {
        retinue.release(summon.entity());
        vanish(summon);
        continue;
      }
      spec.behaviour().step(caster, entity);
    }
  }

  /** Removes every summon {@code caster} owns. */
  void endFor(UUID caster) {
    retinue.releaseCaster(caster).forEach(this::vanish);
  }

  /** Removes every summon, at shutdown. */
  void removeAll() {
    retinue.releaseAll().forEach(this::vanish);
  }

  private void vanish(Retinue.Summon summon) {
    specs.remove(summon.entity());
    var entity = entities.remove(summon.entity());
    if (entity != null && entity.isValid()) {
      SpellKind.byId(summon.spell())
          .ifPresent(kind -> fx.burst(kind, entity.getLocation().add(0, 0.5, 0), 8, 0.3));
      entity.remove();
    }
  }

  private Optional<Retinue.Summon> summonOf(Entity entity) {
    return retinue.isEmpty() ? Optional.empty() : retinue.of(entity.getUniqueId());
  }

  /** The online caster an active summon acts for. */
  Optional<Player> casterOf(Entity entity) {
    return summonOf(entity).map(summon -> clock.server().getPlayer(summon.caster()));
  }

  private void refuse(Entity entity, Cancellable event) {
    if (summonOf(entity).isPresent()) {
      event.setCancelled(true);
    }
  }

  /** A summon's hit, by its spec: taken, ignored, or the end of a decoy. */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onHurt(EntityDamageEvent event) {
    var summon = summonOf(event.getEntity());
    var spec = summon.map(found -> specs.get(found.entity()));
    if (summon.isEmpty() || spec.isEmpty()) {
      return;
    }
    switch (spec.get().hurt()) {
      case FIGHTS -> {}
      case IGNORES -> event.setCancelled(true);
      case VANISHES -> {
        event.setCancelled(true);
        if (!DamageType.FALL.equals(event.getDamageSource().getDamageType())) {
          retinue.release(summon.get().entity());
          vanish(summon.get());
        }
      }
    }
  }

  /** A summon only hurts what its caster could. */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onStrike(EntityDamageByEntityEvent event) {
    var damager = event.getDamager();
    var source =
        damager instanceof Projectile shot && shot.getShooter() instanceof Entity shooter
            ? shooter
            : damager;
    summonOf(source)
        .ifPresent(summon -> {
          var caster = clock.server().getPlayer(summon.caster());
          if (caster == null
              || !(event.getEntity() instanceof LivingEntity victim)
              || !mayAttack(caster, victim)) {
            event.setCancelled(true);
          }
        });
  }

  /**
   * A summon picks only targets its caster could hurt; a hostile monster about to target a caster
   * turns on their nearest luring decoy instead.
   */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onTarget(EntityTargetLivingEntityEvent event) {
    var target = event.getTarget();
    if (target == null || retinue.isEmpty()) {
      return;
    }
    var hunter = summonOf(event.getEntity());
    if (hunter.isPresent()) {
      var caster = clock.server().getPlayer(hunter.get().caster());
      if (caster == null || !mayAttack(caster, target)) {
        event.setCancelled(true);
      }
      return;
    }
    if (target instanceof Player caster
        && event.getEntity() instanceof Mob mob
        && mob instanceof Enemy
        && !targets.isImmune(mob)
        && guard.harmDenial(caster, mob).isEmpty()) {
      lure(caster, mob).ifPresent(event::setTarget);
    }
  }

  /** {@code caster}'s nearest luring summon within its lure of {@code mob}, if any. */
  private Optional<LivingEntity> lure(Player caster, Mob mob) {
    var at = mob.getLocation();
    return retinue.ownedBy(caster.getUniqueId()).stream()
        .flatMap(summon -> {
          var entity = entities.get(summon.entity());
          var spec = specs.get(summon.entity());
          return entity instanceof LivingEntity decoy
                  && decoy.isValid()
                  && spec != null
                  && spec.lure() > 0
                  && decoy.getWorld().equals(at.getWorld())
                  && decoy.getLocation().distance(at) <= spec.lure()
              ? Stream.of(decoy)
              : Stream.empty();
        })
        .min(Comparator.comparingDouble(decoy -> decoy.getLocation().distanceSquared(at)));
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onInteract(PlayerInteractEntityEvent event) {
    refuse(event.getRightClicked(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onInteractAt(PlayerInteractAtEntityEvent event) {
    refuse(event.getRightClicked(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onLeash(PlayerLeashEntityEvent event) {
    refuse(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onMount(EntityMountEvent event) {
    refuse(event.getMount(), event);
    refuse(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onEnterBlock(EntityEnterBlockEvent event) {
    refuse(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onPickup(EntityPickupItemEvent event) {
    refuse(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onChangeBlock(EntityChangeBlockEvent event) {
    refuse(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onBreed(EntityBreedEvent event) {
    refuse(event.getMother(), event);
    refuse(event.getFather(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onTransform(EntityTransformEvent event) {
    refuse(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onPortal(EntityPortalEvent event) {
    refuse(event.getEntity(), event);
  }

  /** A summon that dies leaves nothing behind. */
  @EventHandler(priority = EventPriority.HIGHEST)
  void onDeath(EntityDeathEvent event) {
    summonOf(event.getEntity())
        .ifPresent(summon -> {
          event.getDrops().clear();
          event.setDroppedExp(0);
          retinue.release(summon.entity());
          specs.remove(summon.entity());
          entities.remove(summon.entity());
        });
    if (event.getEntity() instanceof Player caster) {
      endFor(caster.getUniqueId());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    endFor(event.getPlayer().getUniqueId());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onWorldChange(PlayerChangedWorldEvent event) {
    endFor(event.getPlayer().getUniqueId());
  }

  /** A summon whose chunk unloads is gone: it is not saved, so it is forgotten too. */
  @EventHandler
  void onUnload(EntitiesUnloadEvent event) {
    for (var entity : event.getEntities()) {
      summonOf(entity).ifPresent(summon -> dismiss(summon.entity()));
    }
  }

  /** Removes a marked summon a crash saved, which no spell tracks any more. */
  @EventHandler
  void onLoad(EntitiesLoadEvent event) {
    for (var entity : event.getEntities()) {
      if (entity.getPersistentDataContainer().has(MARKER, PersistentDataType.STRING)
          && retinue.of(entity.getUniqueId()).isEmpty()) {
        entity.remove();
      }
    }
  }
}
