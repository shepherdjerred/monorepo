package com.shepherdjerred.thestorm.arena.adapter.paper;

import static java.util.Comparator.comparingDouble;

import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackagePerk;
import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackageState;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Vector;
import org.jspecify.annotations.Nullable;

/**
 * Runtime combat and movement behaviors for all 18 Minecraft-native Care Package perks. Uses a
 * re-entrancy guard, respects boss heart immunity, never harms players/wolves and never breaks
 * blocks.
 */
final class CarePackageCombat {

  private static final int TICKS_PER_SECOND = 20;
  private static final int RECALL_SAMPLES = 12;

  record Strike(double damage, boolean melee, @Nullable UUID arrowId) {}

  record Attack(Player player, LivingEntity target, Strike strike) {}

  record HitTaken(Player player, @Nullable LivingEntity attacker, double damage, boolean blocked) {}

  private record SnapshotPoint(Location location, double health) {}

  private static final class FighterRuntime {
    int hits;
    int meleeHits;
    int kills;
    Instant enderSlipReady = Instant.MIN;
    Instant counterReady = Instant.MIN;
    Instant recallReady = Instant.MIN;
    Instant nextBeacon = Instant.MIN;
    Instant nextCinder = Instant.MIN;
    Instant nextCrucible = Instant.MIN;
    final ArrayDeque<SnapshotPoint> trail = new ArrayDeque<>();
  }

  private final ArenaWorld world;
  private final PaperContext context;
  private final Keys keys;
  private final CarePackageAttributes attributes;
  private final CarePackageEffects effects;
  private final Map<UUID, FighterRuntime> runtimes = new HashMap<>();
  private final Set<UUID> fullChargeArrows = new HashSet<>();
  private boolean scriptedDamage;

  CarePackageCombat(
      ArenaWorld world, PaperContext context, Keys keys, CarePackageAttributes attributes) {
    this.world = world;
    this.context = context;
    this.keys = keys;
    this.attributes = attributes;
    this.effects = new CarePackageEffects(world, context);
  }

  boolean scriptedDamage() {
    return scriptedDamage;
  }

  void grantSatchel(Player player) {
    var max = player.getAttribute(Attribute.MAX_HEALTH);
    if (max != null) {
      player.setHealth(max.getValue());
    }
    attributes.grantAbsorption(player, 4.0);
    var apples = ItemStack.of(Material.GOLDEN_APPLE, 2);
    keys.tag(apples);
    var totem = ItemStack.of(Material.TOTEM_OF_UNDYING, 1);
    keys.tag(totem);
    Hotbar.give(player.getInventory(), apples);
    Hotbar.give(player.getInventory(), totem);
    player.getWorld().playSound(Places.at(player), Sound.ENTITY_PLAYER_LEVELUP, 0.9f, 1.25f);
    player
        .getWorld()
        .spawnParticle(
            Particle.TOTEM_OF_UNDYING, Places.at(player).add(0, 1, 0), 20, 0.5, 0.5, 0.5, 0.1);
  }

  void markFullChargeArrow(UUID arrowId) {
    fullChargeArrows.add(arrowId);
  }

  void onAttackMob(Attack attack, CarePackageState state) {
    var player = attack.player();
    var target = attack.target();
    var strike = attack.strike();
    var damage = strike.damage();
    if (scriptedDamage || !canHarmWaveMob(target)) {
      return;
    }
    var rt = runtime(player.getUniqueId());
    rt.hits++;
    if (strike.melee()) {
      rt.meleeHits++;
    }
    if (state.has(CarePackagePerk.WITHERS_HUNGER)) {
      heal(player, 1.0);
      attributes.syncBerserker(player, state);
    }
    if (state.has(CarePackagePerk.LODESTONE_PULL) && rt.hits % 5 == 0) {
      lodestonePull(target);
    }
    if (state.has(CarePackagePerk.SPLIT_SHAFT_VOLLEY)
        && strike.arrowId() != null
        && fullChargeArrows.remove(strike.arrowId())) {
      splitShaftVolley(player, target, Math.max(3.0, damage * 0.55));
    }
    if (state.has(CarePackagePerk.CONDUCTIVE_CHAIN)) {
      conductiveChain(player, target, Math.max(1.5, damage * 0.35));
    }
    if (strike.melee() && state.has(CarePackagePerk.AFTERIMAGE_BLADE) && rt.meleeHits % 3 == 0) {
      afterimageBlade(player, target, Math.max(3.0, damage * 0.65));
    }
    if (state.has(CarePackagePerk.THUNDERHEAD_MANTLE) && rt.hits % 6 == 0) {
      thunderheadMantle(player, target);
    }
  }

  boolean onFighterDamaged(HitTaken hit, CarePackageState state) {
    var player = hit.player();
    var attacker = hit.attacker();
    var incomingDamage = hit.damage();
    var now = context.time().instant();
    var rt = runtime(player.getUniqueId());
    if (attacker != null
        && world.isWaveMob(attacker)
        && state.has(CarePackagePerk.SHIELDBREAKER_COUNTER)
        && (hit.blocked() || incomingDamage >= 3.0)
        && !now.isBefore(rt.counterReady)) {
      rt.counterReady = now.plusSeconds(6);
      shieldbreakerCounter(player, Math.max(4.0, incomingDamage * 1.5));
    }
    var projectedHealth = player.getHealth() - incomingDamage;
    if (projectedHealth <= 0.0
        && state.has(CarePackagePerk.RECALL_HOURGLASS)
        && !now.isBefore(rt.recallReady)) {
      rt.recallReady = now.plusSeconds(45);
      triggerRecall(player, rt);
      return true;
    }
    var max = maxHealth(player);
    if (projectedHealth > 0.0
        && projectedHealth <= max * 0.4
        && state.has(CarePackagePerk.ENDER_SLIP)
        && !now.isBefore(rt.enderSlipReady)) {
      rt.enderSlipReady = now.plusSeconds(25);
      triggerEnderSlip(player);
    }
    if (state.has(CarePackagePerk.WITHERS_HUNGER)) {
      context.scheduler().runOnMainThread(() -> attributes.syncBerserker(player, state));
    }
    return false;
  }

  boolean onFallDamage(Player player, double fallDistance, CarePackageState state) {
    var immune =
        state.has(CarePackagePerk.MACE_DROP_MOMENTUM) || state.has(CarePackagePerk.VEX_FORM);
    if (state.has(CarePackagePerk.MACE_DROP_MOMENTUM) && fallDistance >= 2.0) {
      var bonus = Math.min(16.0, 3.0 + fallDistance * 1.4);
      var origin = Places.at(player);
      nearbyEnemies(origin, 4.5)
          .forEach(mob -> {
            dealScripted(mob, player, bonus);
            pushAway(origin, mob, 0.65, 0.38);
          });
      player
          .getWorld()
          .spawnParticle(Particle.EXPLOSION, origin.clone().add(0, 0.3, 0), 4, 1.2, 0.2, 1.2, 0);
      player.getWorld().playSound(origin, Sound.ENTITY_GENERIC_EXPLODE, 0.7f, 1.3f);
    }
    return immune;
  }

  void onMobKilled(Player killer, Location at, CarePackageState state) {
    var rt = runtime(killer.getUniqueId());
    rt.kills++;
    if (state.has(CarePackagePerk.SPIRIT_HOUND_CALL) && context.random().nextDouble() < 0.30) {
      effects.spawnSpiritHound(killer, at);
    }
    if (state.has(CarePackagePerk.OMINOUS_WAGER) && rt.kills % 10 == 0) {
      heal(killer, 6.0);
      killer.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, 6 * TICKS_PER_SECOND, 1));
      killer
          .getWorld()
          .spawnParticle(
              Particle.TOTEM_OF_UNDYING, Places.at(killer).add(0, 1, 0), 16, 0.4, 0.5, 0.4, 0.08);
      killer.getWorld().playSound(Places.at(killer), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 1.0f, 1.3f);
      Texts.info(killer, "Ominous Wager burst! Healed 3 hearts and gained Speed II.");
    }
  }

  void tick(Collection<Player> fighters, Map<UUID, CarePackageState> states) {
    var now = context.time().instant();
    effects.tick(
        now,
        fighters,
        (mob, owner) -> dealScripted(mob, owner, 1.0),
        (mob, owner) -> dealScripted(mob, owner, 9.0));
    fullChargeArrows.removeIf(id -> context.server().getEntity(id) == null);
    for (var fighter : fighters) {
      var state = states.get(fighter.getUniqueId());
      if (state == null || fighter.isDead()) {
        continue;
      }
      tickFighter(fighter, state, now);
    }
  }

  private void tickFighter(Player player, CarePackageState state, Instant now) {
    var rt = runtime(player.getUniqueId());
    if (state.has(CarePackagePerk.RECALL_HOURGLASS)) {
      rt.trail.addLast(new SnapshotPoint(Places.at(player).clone(), player.getHealth()));
      while (rt.trail.size() > RECALL_SAMPLES) {
        rt.trail.removeFirst();
      }
    }
    if (state.has(CarePackagePerk.CINDER_STRIDE)
        && player.isSprinting()
        && !now.isBefore(rt.nextCinder)) {
      rt.nextCinder = now.plusMillis(500);
      effects.dropCinder(player, now);
    }
    if (state.has(CarePackagePerk.NETHERITE_CRUCIBLE) && !now.isBefore(rt.nextCrucible)) {
      rt.nextCrucible = now.plusSeconds(1);
      effects.pulseCrucible(
          player,
          nearbyEnemies(Places.at(player), 4.0),
          (mob, owner) -> dealScripted(mob, owner, 2.0));
    }
    if (state.has(CarePackagePerk.SKY_BEACON_JUDGEMENT)
        && !now.isBefore(rt.nextBeacon)
        && effects.scheduleSkyStrike(player, now)) {
      rt.nextBeacon = now.plusSeconds(10);
    }
    if (state.has(CarePackagePerk.WITHERS_HUNGER)) {
      attributes.syncBerserker(player, state);
    }
  }

  private void lodestonePull(LivingEntity target) {
    var center = target.getLocation();
    nearbyEnemies(center, 6.0)
        .forEach(mob -> {
          if (!mob.equals(target) && !isBoss(mob)) {
            var pull = center.toVector().subtract(mob.getLocation().toVector());
            if (pull.lengthSquared() > 0.05) {
              mob.setVelocity(pull.normalize().multiply(0.85).setY(0.18));
            }
            mob.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, 60, 1));
          }
        });
    center
        .getWorld()
        .spawnParticle(Particle.PORTAL, center.clone().add(0, 1, 0), 28, 0.8, 0.5, 0.8, 0.2);
    center.getWorld().playSound(center, Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.9f, 0.7f);
  }

  private void splitShaftVolley(Player player, LivingEntity primary, double splinterDamage) {
    var origin = primary.getLocation().add(0, 1.0, 0);
    nearbyEnemies(primary.getLocation(), 6.5).stream()
        .filter(mob -> !mob.equals(primary))
        .limit(2)
        .forEach(mob -> {
          var dir = mob.getLocation().add(0, 1, 0).toVector().subtract(origin.toVector());
          if (dir.lengthSquared() > 0.01) {
            var splinter = origin.getWorld().spawnArrow(origin, dir.normalize(), 1.5f, 2.0f);
            splinter.setShooter(player);
            splinter.setPickupStatus(Arrow.PickupStatus.DISALLOWED);
          }
          dealScripted(mob, player, splinterDamage);
        });
  }

  private void conductiveChain(Player player, LivingEntity primary, double arcDamage) {
    nearbyEnemies(primary.getLocation(), 5.5).stream()
        .filter(mob -> !mob.equals(primary))
        .limit(3)
        .forEach(mob -> {
          mob.getWorld()
              .spawnParticle(
                  Particle.ELECTRIC_SPARK, mob.getLocation().add(0, 1, 0), 10, 0.3, 0.4, 0.3, 0.05);
          dealScripted(mob, player, arcDamage);
        });
  }

  private void afterimageBlade(Player player, LivingEntity primary, double echoDamage) {
    var loc = primary.getLocation().clone();
    var _ =
        context
            .scheduler()
            .runOnMainThreadLater(
                Duration.ofMillis(300),
                () -> {
                  if (!player.isValid() || player.isDead()) {
                    return;
                  }
                  loc.getWorld()
                      .spawnParticle(
                          Particle.SWEEP_ATTACK, loc.clone().add(0, 1, 0), 2, 0.6, 0.2, 0.6, 0);
                  loc.getWorld()
                      .spawnParticle(
                          Particle.SCULK_SOUL, loc.clone().add(0, 1, 0), 10, 0.5, 0.3, 0.5, 0.02);
                  nearbyEnemies(loc, 3.5).forEach(mob -> dealScripted(mob, player, echoDamage));
                });
  }

  private void shieldbreakerCounter(Player player, double reflected) {
    var origin = Places.at(player);
    nearbyEnemies(origin, 4.5)
        .forEach(mob -> {
          dealScripted(mob, player, reflected);
          pushAway(origin, mob, 0.95, 0.3);
        });
    origin.getWorld().spawnParticle(Particle.SONIC_BOOM, origin.clone().add(0, 1, 0), 1);
    origin.getWorld().playSound(origin, Sound.ITEM_SHIELD_BLOCK, 1.0f, 0.8f);
  }

  private void thunderheadMantle(Player player, LivingEntity primary) {
    nearbyEnemies(primary.getLocation(), 10.0).stream()
        .limit(6)
        .forEach(mob -> {
          mob.getWorld().strikeLightningEffect(mob.getLocation());
          dealScripted(mob, player, 6.0);
        });
  }

  private void triggerEnderSlip(Player player) {
    var start = Places.at(player).clone();
    nearbyEnemies(start, 4.5)
        .forEach(mob -> {
          dealScripted(mob, player, 5.0);
          pushAway(start, mob, 0.85, 0.25);
        });
    var dir = Places.at(player).getDirection().setY(0);
    if (dir.lengthSquared() < 0.01) {
      dir = new Vector(1, 0, 0);
    }
    dir.normalize();
    var dest = start.clone();
    for (var step = 1; step <= 6; step++) {
      var candidate = start.clone().add(dir.clone().multiply(step));
      if (world.contains(candidate)
          && candidate.getBlock().isPassable()
          && candidate.clone().add(0, 1, 0).getBlock().isPassable()) {
        dest = candidate;
      } else {
        break;
      }
    }
    player.teleport(dest);
    player.addPotionEffect(
        new PotionEffect(PotionEffectType.INVISIBILITY, 3 * TICKS_PER_SECOND, 0));
    player.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, 3 * TICKS_PER_SECOND, 1));
    start.getWorld().spawnParticle(Particle.PORTAL, start.add(0, 1, 0), 30, 0.5, 0.5, 0.5, 0.2);
    start.getWorld().playSound(dest, Sound.ENTITY_ENDERMAN_TELEPORT, 1.0f, 1.1f);
    Texts.info(player, "Ender Slip triggered! Blinked clear with 3s Invisibility.");
  }

  private void triggerRecall(Player player, FighterRuntime rt) {
    var rewind =
        rt.trail.isEmpty()
            ? new SnapshotPoint(Places.at(player), maxHealth(player) * 0.6)
            : rt.trail.peekFirst();
    var target = world.contains(rewind.location()) ? rewind.location() : Places.at(player);
    player.teleport(target);
    var restored = Math.max(maxHealth(player) * 0.6, Math.min(maxHealth(player), rewind.health()));
    player.setHealth(restored);
    player.setFireTicks(0);
    player.setFallDistance(0);
    target
        .getWorld()
        .spawnParticle(
            Particle.REVERSE_PORTAL, target.clone().add(0, 1, 0), 40, 0.6, 0.8, 0.6, 0.15);
    target.getWorld().playSound(target, Sound.BLOCK_BEACON_ACTIVATE, 1.0f, 1.4f);
    Texts.info(player, "Recall Hourglass rewound you 3 seconds back in time!");
  }

  private List<LivingEntity> nearbyEnemies(Location center, double radius) {
    var sq = radius * radius;
    return world.enemies().stream()
        .filter(this::canHarmWaveMob)
        .filter(mob ->
            mob.getWorld().equals(center.getWorld())
                && mob.getLocation().distanceSquared(center) <= sq)
        .sorted(comparingDouble(mob -> mob.getLocation().distanceSquared(center)))
        .toList();
  }

  private boolean canHarmWaveMob(LivingEntity mob) {
    if (!mob.isValid() || mob.isDead() || !world.isWaveMob(mob)) {
      return false;
    }
    return world
        .boss()
        .filter(boss -> boss.entity().equals(mob) && boss.guardedByHeart())
        .isEmpty();
  }

  private boolean isBoss(LivingEntity mob) {
    return world.boss().filter(boss -> boss.entity().equals(mob)).isPresent();
  }

  private void dealScripted(LivingEntity target, Player source, double amount) {
    if (!canHarmWaveMob(target) || amount <= 0) {
      return;
    }
    scriptedDamage = true;
    try {
      target.damage(amount, source);
    } finally {
      scriptedDamage = false;
    }
  }

  private void pushAway(Location origin, LivingEntity mob, double horizontal, double vertical) {
    if (isBoss(mob)) {
      return;
    }
    var push = mob.getLocation().toVector().subtract(origin.toVector()).setY(0);
    if (push.lengthSquared() > 0.01) {
      mob.setVelocity(push.normalize().multiply(horizontal).setY(vertical));
    }
  }

  private static void heal(Player player, double amount) {
    var max = maxHealth(player);
    player.setHealth(Math.min(max, player.getHealth() + amount));
  }

  private static double maxHealth(Player player) {
    var attr = player.getAttribute(Attribute.MAX_HEALTH);
    return attr == null ? 20.0 : attr.getValue();
  }

  private FighterRuntime runtime(UUID id) {
    return runtimes.computeIfAbsent(id, _ -> new FighterRuntime());
  }

  void leave(UUID id) {
    runtimes.remove(id);
    effects.leave(id);
  }

  void reset() {
    runtimes.clear();
    fullChargeArrows.clear();
    effects.reset();
  }
}
