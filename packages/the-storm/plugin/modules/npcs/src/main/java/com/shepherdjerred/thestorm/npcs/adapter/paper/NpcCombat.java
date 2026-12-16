package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.NpcDamageGuard;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.mobs.app.BeginnerStatus;
import com.shepherdjerred.thestorm.npcs.app.NpcStateStore;
import com.shepherdjerred.thestorm.npcs.domain.NpcsCopy;
import com.shepherdjerred.thestorm.npcs.domain.combat.NpcLedger;
import com.shepherdjerred.thestorm.npcs.domain.combat.WarningDeck;
import com.shepherdjerred.thestorm.npcs.domain.config.NpcsConfig;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import net.kyori.adventure.text.Component;
import org.bukkit.FluidCollisionMode;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

/** Main-thread encounters and perception, backed by the durable pure warning/death ledger. */
final class NpcCombat {
  private record Encounter(UUID target, Location origin, boolean defend, long untilTick) {
    Encounter {
      origin = origin.clone();
    }
  }

  private record Seen(long tick, Optional<LivingEntity> threat) {}

  private record Watch(String npc, double distance, Optional<Encounter> assignment) {}

  private final NpcWorld world;
  private final NpcsConfig config;
  private final ModuleContext context;
  private final NpcStateStore store;
  private final BeginnerStatus beginner;
  private final NpcLedger ledger = new NpcLedger();
  private final WarningDeck warnings;
  private final Map<String, Encounter> encounters = new HashMap<>();
  private final Map<String, Seen> observations = new HashMap<>();
  private final Map<String, UUID> retreated = new HashMap<>();
  private final Map<String, UUID> dyingBodies = new HashMap<>();
  private boolean ready;
  private boolean closed;
  private long tick;

  NpcCombat(NpcWorld world, NpcsConfig config, ModuleContext context, NpcStateStore store) {
    this.world = world;
    this.config = config;
    this.context = context;
    this.store = store;
    this.beginner = context.services().require(BeginnerStatus.class);
    warnings = new WarningDeck(config.warningPhrases(), context.random());
  }

  void initialize() {
    var _ =
        store
            .load()
            .whenCompleteAsync(
                (snapshot, failure) -> {
                  if (closed) {
                    return;
                  }
                  if (failure != null) {
                    fail(failure);
                    return;
                  }
                  try {
                    ledger.restore(snapshot);
                    ready = true;
                    expire();
                    world.reconcileWhenReady();
                  } catch (RuntimeException error) {
                    fail(error);
                  }
                },
                context.scheduler().mainThread());
  }

  boolean ready() {
    return ready && !closed;
  }

  boolean awaitingDawn(String npc) {
    return ledger.awaitingDawn(npc);
  }

  boolean reacting(String npc) {
    var seen = observations.get(npc);
    return encounters.containsKey(npc) || (seen != null && seen.threat().isPresent());
  }

  /** Called before animation, including when no players are nearby. */
  void tick() {
    tick++;
    if (tick % config.animation().thinkIntervalTicks() == 0 && expire()) {
      world.reconcile();
    }
  }

  void hit(NpcDefinition npc, LivingEntity victim, LivingEntity attacker, boolean lethal) {
    if (!ready()
        || !responsible(attacker)
        || victim.equals(attacker)
        || protectsBeginner(attacker)) {
      return;
    }
    // A fresh attack is a new incident, even if the attacker escaped an earlier pursuit.
    retreated.values().removeIf(attacker.getUniqueId()::equals);
    var defend = true;
    if (attacker instanceof Player player) {
      var at = victim.getWorld();
      var response =
          ledger.hit(
              new NpcLedger.Attack(
                  at.getKey().asString(), npc.id(), player.getUniqueId(), at.getFullTime()),
              lethal);
      persist();
      defend = response == NpcLedger.Response.DEFEND;
      if (!defend) {
        var suffix =
            response == NpcLedger.Response.FINAL_WARNING
                ? NpcsCopy.combatWarningFinal()
                : NpcsCopy.combatWarningFirst();
        player.sendMessage(HouseStyle.error(npc.name(), Component.text(warnings.next() + suffix)));
      } else {
        player.sendMessage(
            HouseStyle.error(npc.name(), Component.text(NpcsCopy.combatDefendWatch())));
      }
    }
    if (!eligible(attacker)) {
      // Projectile owners can disconnect before impact; the durable offense still counts.
      return;
    }
    encounters.put(
        npc.id(),
        new Encounter(
            attacker.getUniqueId(),
            victim.getLocation(),
            defend,
            defend ? Long.MAX_VALUE : tick + 100));
    observations.remove(npc.id());
    world.interrupt(npc.id());
    if (defend) {
      alert(victim.getLocation(), attacker);
    }
  }

  void died(NpcDefinition npc, LivingEntity victim, Optional<LivingEntity> attacker) {
    if (!ready()) {
      throw new IllegalStateException("NPC death before state hydration");
    }
    var at = victim.getWorld();
    attacker
        .filter(this::responsible)
        .ifPresent(source -> {
          if (source instanceof Player player) {
            ledger.accuse(at.getKey().asString(), player.getUniqueId(), at.getFullTime());
          }
          if (eligible(source)) {
            alert(victim.getLocation(), source);
          }
        });
    ledger.died(at.getKey().asString(), npc.id(), at.getFullTime());
    dyingBodies.put(npc.id(), victim.getUniqueId());
    persist();
    forget(npc.id());
    world.interrupt(npc.id());
  }

  Optional<LivingEntity> threat(NpcDefinition npc, LivingEntity entity) {
    var feet = entity.getLocation();
    releaseRetreat(npc.id(), feet);
    var guard = npc.roles().contains("guard");
    var encounter = encounters.get(npc.id());
    if (encounter != null) {
      var assigned = assigned(npc, encounter, feet, guard);
      if (assigned.isPresent()) {
        return assigned;
      }
      encounters.remove(npc.id());
    }
    var seen = observations.get(npc.id());
    if (seen == null || tick - seen.tick() >= config.animation().thinkIntervalTicks()) {
      var radius = config.guard().detectionRadius();
      var nearby =
          GuardThreats.nearest(
              feet.getWorld().getNearbyEntities(feet, radius, radius, radius),
              new GuardThreats.Search(feet, config.guard()),
              new GuardThreats.Filters(
                  target ->
                      eligible(target)
                          && !protectsBeginner(target)
                          && !retreating(npc.id(), target),
                  target -> wanted(target, feet),
                  target -> visible(entity, target)));
      seen = new Seen(tick, nearby);
      observations.put(npc.id(), seen);
    }
    var target =
        seen.threat()
            .filter(this::eligible)
            .filter(candidate -> !protectsBeginner(candidate))
            .filter(candidate -> !retreating(npc.id(), candidate))
            .filter(candidate -> candidate.getWorld().equals(feet.getWorld()))
            .filter(candidate ->
                candidate.getLocation().distanceSquared(feet)
                    <= config.guard().detectionRadius() * config.guard().detectionRadius())
            .filter(candidate -> !(candidate instanceof Player) || wanted(candidate, feet))
            .filter(candidate -> visible(entity, candidate));
    if (target.isPresent()) {
      var danger = target.get();
      alert(feet, danger);
      if (guard && !encounters.containsKey(npc.id())) {
        observations.put(npc.id(), new Seen(tick, Optional.empty()));
        return Optional.empty();
      }
    }
    return target;
  }

  private static boolean visible(LivingEntity observer, LivingEntity target) {
    if (!observer.getScoreboardTags().contains("storm_scripted_npc")) {
      return observer.hasLineOfSight(target);
    }
    var eye = observer.getEyeLocation();
    var direction = target.getEyeLocation().toVector().subtract(eye.toVector());
    var distance = direction.length();
    return distance == 0
        || observer
                .getWorld()
                .rayTraceBlocks(
                    eye, direction.normalize(), distance, FluidCollisionMode.NEVER, true)
            == null;
  }

  void forget(String npc) {
    encounters.remove(npc);
    observations.remove(npc);
    retreated.remove(npc);
  }

  void shutdown() {
    closed = true;
    encounters.clear();
    observations.clear();
    retreated.clear();
    dyingBodies.clear();
  }

  private Optional<LivingEntity> assigned(
      NpcDefinition definition, Encounter encounter, Location feet, boolean guard) {
    var npc = definition.id();
    var source = context.plugin().getServer().getEntity(encounter.target());
    if (!(source instanceof LivingEntity attacker)
        || !eligible(attacker)
        || protectsBeginner(attacker)
        || !attacker.getWorld().equals(feet.getWorld())
        || encounter.untilTick() <= tick) {
      return Optional.empty();
    }
    if (guard && (!encounter.defend() || (attacker instanceof Player && !wanted(attacker, feet)))) {
      return Optional.empty();
    }
    var bound = guard ? config.guard().pursuitRadius() : config.guard().detectionRadius();
    var origin = guard ? encounter.origin() : feet;
    if (attacker.getLocation().distanceSquared(origin) > bound * bound
        || (guard && feet.distanceSquared(origin) > bound * bound)) {
      if (guard) {
        retreated.put(npc, attacker.getUniqueId());
        observations.remove(npc);
      }
      return Optional.empty();
    }
    return Optional.of(attacker);
  }

  /** Do not restart the same chase at a new origin while the escaped attacker stays alongside. */
  private boolean retreating(String npc, LivingEntity target) {
    return target.getUniqueId().equals(retreated.get(npc));
  }

  private void releaseRetreat(String npc, Location feet) {
    var target = retreated.get(npc);
    if (target == null) {
      return;
    }
    var source = context.plugin().getServer().getEntity(target);
    var radius = config.guard().responseRadius();
    if (!(source instanceof LivingEntity living)
        || !eligible(living)
        || !living.getWorld().equals(feet.getWorld())
        || living.getLocation().distanceSquared(feet) > radius * radius) {
      retreated.remove(npc);
    }
  }

  private void alert(Location incident, LivingEntity attacker) {
    if (protectsBeginner(attacker)) return;
    var radius = config.guard().responseRadius();
    var watches =
        world.definitions().stream()
            .filter(npc -> npc.roles().contains("guard"))
            .flatMap(npc ->
                world
                    .entity(npc.id())
                    .filter(LivingEntity::isValid)
                    .filter(body -> !body.isDead() && body.getWorld().equals(incident.getWorld()))
                    .map(body ->
                        new Watch(
                            npc.id(),
                            body.getLocation().distanceSquared(incident),
                            Optional.ofNullable(encounters.get(npc.id()))
                                .filter(Encounter::defend)))
                    .stream())
            .toList();
    if (watches.stream()
        .flatMap(watch -> watch.assignment().stream())
        .anyMatch(encounter -> encounter.target().equals(attacker.getUniqueId()))) return;
    watches.stream()
        .filter(watch -> watch.assignment().isEmpty() && watch.distance() <= radius * radius)
        .filter(watch -> !retreating(watch.npc(), attacker))
        .min(java.util.Comparator.comparingDouble(Watch::distance).thenComparing(Watch::npc))
        .ifPresent(watch -> {
          encounters.put(
              watch.npc(), new Encounter(attacker.getUniqueId(), incident, true, Long.MAX_VALUE));
          observations.remove(watch.npc());
          world.interrupt(watch.npc());
        });
  }

  private boolean wanted(LivingEntity entity, Location feet) {
    return entity instanceof Player player
        && ledger.isWanted(
            feet.getWorld().getKey().asString(),
            player.getUniqueId(),
            feet.getWorld().getFullTime());
  }

  boolean protectsBeginner(Entity entity) {
    return NpcDamageGuard.protectsHuman(entity, beginner::protectsFromNpcs);
  }

  private boolean eligible(LivingEntity entity) {
    return entity.isValid()
        && !entity.isDead()
        && world.npcOf(entity).isEmpty()
        && !world.isMount(entity)
        && !world.isNavigator(entity)
        && (!(entity instanceof Player player) || player.getGameMode() != GameMode.SPECTATOR);
  }

  private boolean responsible(LivingEntity entity) {
    return entity instanceof Player player
        ? player.getGameMode() != GameMode.SPECTATOR
        : eligible(entity);
  }

  private boolean expire() {
    var clocks =
        context.plugin().getServer().getWorlds().stream()
            .collect(
                Collectors.toUnmodifiableMap(
                    at -> at.getKey().asString(), org.bukkit.World::getFullTime));
    // Paper retains a dead Citizens player's UUID in its world during the death animation.
    dyingBodies.values().removeIf(id -> context.plugin().getServer().getEntity(id) == null);
    if (!ledger.expire(clocks, dyingBodies.keySet())) {
      return false;
    }
    persist();
    return true;
  }

  /** Persists a snapshot without this player's combat history. */
  public java.util.concurrent.CompletableFuture<Void> reset(UUID player) {
    ledger.reset(player);
    return store.save(ledger.snapshot());
  }

  private void persist() {
    var _ =
        store
            .save(ledger.snapshot())
            .whenCompleteAsync(
                (done, failure) -> {
                  if (failure != null && !closed) {
                    fail(failure);
                  }
                },
                context.scheduler().mainThread());
  }

  private void fail(Throwable failure) {
    context.logger().error("NPC state persistence failed; stopping the server", failure);
    ready = false;
    context.plugin().getServer().shutdown();
  }
}
