package com.shepherdjerred.thestorm.mobs.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.protection.HostileMobProtection;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.mobs.adapter.paper.CombatCooldowns.Engagement;
import com.shepherdjerred.thestorm.mobs.adapter.paper.CombatCooldowns.Tier;
import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoves.Cast;
import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoves.Trigger;
import com.shepherdjerred.thestorm.mobs.domain.config.BeginnerLuck;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Supplier;
import org.bukkit.GameMode;
import org.bukkit.NamespacedKey;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Boss;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Fireball;
import org.bukkit.entity.Ghast;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.Snowball;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityCombustByEntityEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/** Enables species moves only during engaged, levelled survival fights. Main thread only. */
final class MobCombatMechanics implements Listener {
  private static final int REACTION_LEVEL = 25;
  private static final int SPECIAL_LEVEL = 50;
  private static final Duration SAMPLE_PERIOD = Duration.ofMillis(250);
  private static final Duration WARNING = Duration.ofSeconds(1);
  private static final long CHARGE_WINDOW_MILLIS = 2_000;
  private static final double MELEE_DISTANCE_SQUARED = 3 * 3;
  private static final double ENGAGEMENT_DISTANCE_SQUARED = 64 * 64;
  private static final NamespacedKey ORIGINAL_GHAST =
      new NamespacedKey("thestorm", "original_ghast");

  private final ModuleContext context;
  private final LevelApplier levels;
  private final SealedWorlds sealed;
  private final MobMoves moves;
  private final Supplier<HostileMobProtection> protection;
  private final BeginnerProtection beginner;
  private final BeginnerLuck beginnerRules;
  private final CombatCooldowns cooldowns = new CombatCooldowns();
  private final Map<UUID, Fight> fights = new HashMap<>();
  private @Nullable Cancellable task;
  private boolean executingMove;

  MobCombatMechanics(
      ModuleContext context,
      LevelApplier levels,
      SealedWorlds sealed,
      CombatProtection combatProtection) {
    this.context = context;
    this.levels = levels;
    this.sealed = sealed;
    this.protection = combatProtection.protection();
    this.beginner = combatProtection.beginner();
    this.beginnerRules = combatProtection.rules();
    moves = new MobMoves(context);
  }

  record CombatProtection(
      Supplier<HostileMobProtection> protection, BeginnerProtection beginner, BeginnerLuck rules) {}

  void start() {
    task = context.scheduler().repeatOnMainThread(SAMPLE_PERIOD, SAMPLE_PERIOD, this::sample);
  }

  void stop() {
    if (task != null) task.cancel();
    fights.clear();
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onTarget(EntityTargetLivingEntityEvent event) {
    if (!(event.getEntity() instanceof Mob mob)) return;
    if (event.getTarget() instanceof Player player && eligible(mob, player)) {
      engage(mob, player, context.time().millis());
    } else {
      fights.remove(mob.getUniqueId());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onFireball(ProjectileLaunchEvent event) {
    if (event.getEntity() instanceof Fireball fireball
        && fireball.getShooter() instanceof Ghast ghast
        && level(ghast) >= REACTION_LEVEL) {
      fireball
          .getPersistentDataContainer()
          .set(ORIGINAL_GHAST, PersistentDataType.STRING, ghast.getUniqueId().toString());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDamage(EntityDamageByEntityEvent event) {
    if (executingMove
        || event.getDamager().getPersistentDataContainer().has(MobMoveProjectiles.KEY)) return;
    var cause = event.getDamageSource().getCausingEntity();
    if (event.getEntity() instanceof Player player && cause instanceof Mob mob) {
      outgoing(event, mob, player);
    } else if (event.getEntity() instanceof Mob mob && cause instanceof Player player) {
      incoming(event, mob, player);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onGuardedProjectile(EntityDamageByEntityEvent event) {
    if (event.getEntity() instanceof Mob mob
        && event.getDamager() instanceof Projectile projectile
        && projectile.getShooter() instanceof Player
        && level(mob) >= REACTION_LEVEL
        && moves.guardsProjectile(mob)) {
      event.setDamage(event.getDamage() * 0.75);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onSpecialProjectile(EntityDamageByEntityEvent event) {
    if (!event.getDamager().getPersistentDataContainer().has(MobMoveProjectiles.KEY)
        || !(event.getDamageSource().getCausingEntity() instanceof Mob mob)) return;
    if (!(event.getEntity() instanceof Player player) || !eligiblePlayer(player)) {
      event.setCancelled(true);
      return;
    }
    event.setDamage(Math.min(2, event.getDamage()));
    var threshold =
        event
            .getDamager()
            .getPersistentDataContainer()
            .getOrDefault(
                MobMoveProjectiles.MINIMUM_LEVEL, PersistentDataType.INTEGER, SPECIAL_LEVEL);
    if (event.getFinalDamage() > 0 && !claimEffect(mob, player, threshold)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onSpecialFireballCombust(EntityCombustByEntityEvent event) {
    // Native fireballs apply fire before asking whether their damage was allowed.
    if (event.getCombuster().getPersistentDataContainer().has(MobMoveProjectiles.KEY)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onPiglinThrow(ProjectileHitEvent event) {
    if (event.getEntity() instanceof Snowball shot
        && shot.getPersistentDataContainer().has(MobMoveProjectiles.KEY)
        && shot.getShooter() instanceof Mob mob
        && event.getHitEntity() instanceof Player player) {
      var source =
          DamageSource.builder(DamageType.THROWN)
              .withDirectEntity(shot)
              .withCausingEntity(mob)
              .build();
      player.damage(2, source);
    }
  }

  private void outgoing(EntityDamageByEntityEvent event, Mob mob, Player player) {
    if (event.getFinalDamage() > 0) {
      exchange(mob, player, attackTrigger(event, false), true);
    } else if (event.getDamage() > 0 && player.isBlocking()) {
      exchange(mob, player, Trigger.BLOCKED_OUTGOING, false);
    }
  }

  private void incoming(EntityDamageByEntityEvent event, Mob mob, Player player) {
    if (event.getFinalDamage() <= 0) {
      exchange(mob, player, Trigger.BLOCKED_INCOMING, false);
      return;
    }
    var trigger = attackTrigger(event, true);
    if (event.getDamager() instanceof Fireball fireball
        && mob.getUniqueId()
            .toString()
            .equals(
                fireball
                    .getPersistentDataContainer()
                    .get(ORIGINAL_GHAST, PersistentDataType.STRING))) {
      trigger = Trigger.REFLECTED_PROJECTILE;
    }
    exchange(mob, player, trigger, true);
  }

  private static Trigger attackTrigger(EntityDamageByEntityEvent event, boolean incoming) {
    var projectile = event.getDamager() instanceof Projectile;
    if (incoming) return projectile ? Trigger.INCOMING_PROJECTILE : Trigger.INCOMING_MELEE;
    return projectile ? Trigger.OUTGOING_PROJECTILE : Trigger.OUTGOING_MELEE;
  }

  private void exchange(Mob mob, Player player, Trigger trigger, boolean landed) {
    if (!eligible(mob, player) || !player.equals(mob.getTarget())) return;
    var now = context.time().millis();
    var fight = engage(mob, player, now);
    if (landed) fight.engagement.damaged(now);
    if (landed && trigger == Trigger.OUTGOING_MELEE) {
      trigger = fight.landedMelee(now);
    }
    attempt(fight, trigger, now);
  }

  private Fight engage(Mob mob, Player player, long now) {
    return fights.compute(
        mob.getUniqueId(),
        (_, previous) ->
            previous != null && previous.target.equals(player) && previous.sameWorld()
                ? previous
                : new Fight(mob, player, now));
  }

  private void sample() {
    var now = context.time().millis();
    cooldowns.prune(now);
    for (var fight : List.copyOf(fights.values())) {
      if (isCurrent(fight)) {
        if (level(fight.mob) < SPECIAL_LEVEL) fight.pending = null;
        attempt(fight, fight.sampleMovement(now), now);
      } else {
        fights.remove(fight.mob.getUniqueId(), fight);
      }
    }
  }

  private void attempt(Fight fight, Trigger trigger, long now) {
    if (!fight.engagement.ready(now)) return;
    var attempt =
        new CombatCooldowns.Attempt(
            fight.mob.getUniqueId(),
            fight.target.getUniqueId(),
            requireNonNull(fight.target.getLocation()),
            now);
    if (startSpecial(fight, attempt)) return;
    if (cooldowns.available(attempt, Tier.REACTION)
        && moves.canReact(fight.mob, fight.target, trigger)) {
      cooldowns.spend(attempt, Tier.REACTION);
      executeMove(() ->
          moves.react(
              fight.mob,
              fight.target,
              trigger,
              player -> claimEffect(fight.mob, player, REACTION_LEVEL)));
    }
  }

  private boolean startSpecial(Fight fight, CombatCooldowns.Attempt attempt) {
    if (fight.pending != null
        || level(fight.mob) < SPECIAL_LEVEL
        || !cooldowns.available(attempt, Tier.SPECIAL)) return false;
    var prepared = moves.prepare(fight.mob, fight.target);
    if (prepared.isEmpty()) return false;
    var cast = prepared.orElseThrow();
    cooldowns.spend(attempt, Tier.SPECIAL);
    fight.pending = cast;
    moves.warn(cast);
    context.scheduler().runOnMainThreadLater(WARNING, () -> resolve(fight, cast));
    return true;
  }

  private void resolve(Fight fight, Cast cast) {
    if (!Objects.equals(fight.pending, cast)) return;
    fight.pending = null;
    if (isCurrent(fight) && level(fight.mob) >= SPECIAL_LEVEL) {
      executeMove(() ->
          moves.resolve(cast, fight.mob, player -> claimEffect(fight.mob, player, SPECIAL_LEVEL)));
    }
  }

  private void executeMove(Runnable move) {
    executingMove = true;
    try {
      move.run();
    } finally {
      executingMove = false;
    }
  }

  private boolean isCurrent(Fight fight) {
    return fights.get(fight.mob.getUniqueId()) == fight
        && fight.sameWorld()
        && eligible(fight.mob, fight.target)
        && fight.target.equals(fight.mob.getTarget());
  }

  private boolean eligible(Mob mob, Player player) {
    return level(mob) >= REACTION_LEVEL
        && eligiblePlayer(player)
        && mob.getWorld().equals(player.getWorld())
        && mob.getLocation().distanceSquared(requireNonNull(player.getLocation()))
            <= ENGAGEMENT_DISTANCE_SQUARED;
  }

  private int level(Mob mob) {
    if (!(mob instanceof Enemy)
        || mob instanceof Boss
        || !mob.isValid()
        || mob.isDead()
        || sealed.isSealed(mob.getWorld())
        || mob.getPersistentDataContainer().has(MobKeys.ARENA_ENTITY)
        || !MobMoves.hasProfile(mob.getType())) return 0;
    return levels.levelOf(mob).orElse(0);
  }

  boolean claimEffect(Mob mob, Player player, int threshold) {
    var active = beginner.active(player);
    return eligiblePlayer(player)
        && level(mob) >= threshold
        && protection.get().allowsHostileMobHarm(requireNonNull(player.getLocation()))
        && (active.isEmpty()
            || beginnerRules.effectiveLevel(levels.naturalLevel(mob), active.getAsLong())
                >= threshold)
        && cooldowns.claimEffect(player.getUniqueId(), context.time().millis());
  }

  private boolean eligiblePlayer(Player player) {
    var mode = player.getGameMode();
    return player.isOnline()
        && !player.isDead()
        && !sealed.isSealed(player.getWorld())
        && Humans.isHuman(player)
        && (mode == GameMode.SURVIVAL || mode == GameMode.ADVENTURE);
  }

  private static final class Fight {
    private final Mob mob;
    private final Player target;
    private final UUID world;
    private final Engagement engagement;
    private boolean near;
    private boolean sight;
    private boolean meleeHit;
    private long chargeUntil = Long.MIN_VALUE;
    private @Nullable Cast pending;

    Fight(Mob mob, Player target, long now) {
      this.mob = mob;
      this.target = target;
      world = mob.getWorld().getUID();
      engagement = new Engagement(now);
      near = near();
      sight = guardianSight();
    }

    private boolean near() {
      return mob.getLocation().distanceSquared(requireNonNull(target.getLocation()))
          <= MELEE_DISTANCE_SQUARED;
    }

    private boolean sameWorld() {
      return world.equals(mob.getWorld().getUID());
    }

    Trigger landedMelee(long now) {
      meleeHit = true;
      var charged = mob.getType() == EntityType.HOGLIN && ((!near && near()) || now < chargeUntil);
      chargeUntil = Long.MIN_VALUE;
      return charged ? Trigger.CHARGED_MELEE : Trigger.OUTGOING_MELEE;
    }

    Trigger sampleMovement(long now) {
      var nowNear = near();
      var nowVisible = guardianSight();
      var trigger = movement(nowNear, nowVisible);
      if (near != nowNear) {
        if (nowNear && !meleeHit && mob.getType() == EntityType.HOGLIN) {
          chargeUntil = now + CHARGE_WINDOW_MILLIS;
        }
        meleeHit = false;
      }
      near = nowNear;
      sight = nowVisible;
      return trigger;
    }

    private boolean guardianSight() {
      return mob.getType() == EntityType.GUARDIAN && mob.hasLineOfSight(target);
    }

    private Trigger movement(boolean nowNear, boolean nowVisible) {
      if (near != nowNear) {
        if (nowNear) return Trigger.CLOSE;
        return mob.getType() == EntityType.ENDERMITE && !meleeHit
            ? Trigger.MISSED_APPROACH
            : Trigger.RETREAT;
      }
      return sight && !nowVisible ? Trigger.TARGET_LOST_SIGHT : Trigger.TICK;
    }
  }
}
