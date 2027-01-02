package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.domain.ActiveAbility;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillPerks;
import java.time.Duration;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.WeakHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.Tameable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityTameEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.jspecify.annotations.Nullable;

/** PvE combat progression. Weapon perks also apply in consenting, skills-enabled duels. */
final class CombatListener implements Listener {

  private static final Set<String> FARMED_SPAWNS =
      Set.of("SPAWNER", "TRIAL_SPAWNER", "SPAWNER_EGG", "DISPENSE_EGG", "COMMAND", "CUSTOM");
  private static final String QUEST_SPAWNED_TAG = "thestorm:quest_spawned";
  private static final String ARENA_ENTITY_TAG = "thestorm:arena_entity";
  private static final NamespacedKey ARENA_ENTITY_KEY =
      new NamespacedKey("thestorm", "arena_entity");
  private static final double AOE_RADIUS = 3.0;

  private record Hit(UUID playerId, Skill skill, long revision) {}

  private final SkillRuntime runtime;
  private final AbilityManager abilities;
  private final Map<LivingEntity, Hit> lastHits = new WeakHashMap<>();
  private boolean applyingBonusDamage;

  CombatListener(SkillRuntime runtime, AbilityManager abilities) {
    this.runtime = runtime;
    this.abilities = abilities;
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onCombatPerk(EntityDamageByEntityEvent event) {
    if (applyingBonusDamage) {
      return;
    }
    if (event.getEntity() instanceof Player defender) {
      handleDefensivePerks(event, defender);
      var attacker = resolvePlayerAttacker(event);
      if (!event.isCancelled()
          && attacker != null
          && weaponHit(event)
          && runtime.arenas.duelOpponent(attacker, defender)) {
        SkillActivities.combat(event, attacker.getInventory().getItemInMainHand())
            .ifPresent(skill -> applyPlayerCombat(event, attacker, defender, skill));
      }
      return;
    }
    if (event.getEntity() instanceof Tameable pet && pet.getOwner() instanceof Player owner) {
      handlePetDefense(event, owner);
      return;
    }
    if (!(event.getEntity() instanceof LivingEntity victim)) {
      return;
    }
    if (event.getDamager() instanceof Tameable pet && pet.getOwner() instanceof Player owner) {
      if (!ineligibleMob(victim, runtime.inArena(owner))) {
        handlePetAttack(event, pet, owner, victim);
      }
      return;
    }
    var attacker = resolvePlayerAttacker(event);
    if (attacker == null
        || !runtime.combatEligible(attacker)
        || ineligibleMob(victim, runtime.inArena(attacker))) {
      return;
    }
    SkillActivities.combat(event, attacker.getInventory().getItemInMainHand())
        .ifPresent(skill -> applyPlayerCombat(event, attacker, victim, skill));
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onPetEnvironmentalDamage(EntityDamageEvent event) {
    if (event instanceof EntityDamageByEntityEvent
        || !(event.getEntity() instanceof Tameable pet)
        || !(pet.getOwner() instanceof Player owner)
        || !runtime.survival(owner)) {
      return;
    }
    var id = owner.getUniqueId();
    if (runtime.isPerkActive(id, Skill.TAMING, "taming_thick_fur")) {
      double reduction = 0.15 + runtime.perkLevel(id, Skill.TAMING) / 4000.0;
      event.setDamage(event.getDamage() * Math.max(0.25, 1.0 - reduction));
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDamageByEntity(EntityDamageByEntityEvent event) {
    if (!(event.getEntity() instanceof LivingEntity victim) || victim instanceof Player) {
      return;
    }
    if (event.getDamager() instanceof Tameable pet
        && pet.getOwner() instanceof Player owner
        && runtime.survival(owner)) {
      lastHits.put(
          victim,
          new Hit(owner.getUniqueId(), Skill.TAMING, runtime.revision(owner.getUniqueId())));
      return;
    }
    var attacker = resolvePlayerAttacker(event);
    if (attacker == null || !runtime.combatEligible(attacker)) {
      return;
    }
    SkillActivities.combat(event, attacker.getInventory().getItemInMainHand())
        .ifPresentOrElse(
            skill ->
                lastHits.put(
                    victim,
                    new Hit(
                        attacker.getUniqueId(), skill, runtime.revision(attacker.getUniqueId()))),
            () -> lastHits.remove(victim));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDeath(EntityDeathEvent event) {
    var victim = event.getEntity();
    var hit = lastHits.remove(victim);
    if (hit == null) {
      return;
    }
    var killer = resolveKiller(victim, hit);
    if (killer == null
        || hit.revision() != runtime.revision(hit.playerId())
        || !runtime.combatEligible(killer)
        || ineligibleMob(victim, runtime.inArena(killer))) {
      return;
    }
    int xp = SkillActivities.mobExperience(victim, runtime.config());
    runtime.award(
        killer, hit.skill(), xp, SkillRuntime.XpContext.combat(hit.skill(), victim, "mob_kill"));
    if (hit.skill() == Skill.ARCHERY) {
      tryArrowRetrieval(killer);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onTame(EntityTameEvent event) {
    if (event.getOwner() instanceof Player player && runtime.survival(player)) {
      int xp = runtime.config().xpValues().combat().tamingBond();
      runtime.award(
          player,
          Skill.TAMING,
          xp,
          SkillRuntime.XpContext.at(Skill.TAMING, event.getEntity().getLocation(), "tame"));
    }
  }

  private void applyPlayerCombat(
      EntityDamageByEntityEvent event, Player attacker, LivingEntity victim, Skill skill) {
    var id = attacker.getUniqueId();
    int level = runtime.perkLevel(id, skill);
    abilities.triggerIfArmed(attacker, skill);
    var active = abilities.activeAbility(id, skill).orElse(null);
    event.setDamage(event.getDamage() * SkillPerks.combatDamageMultiplier(level));
    switch (skill) {
      case SWORDS -> applySwords(event, attacker, victim, active);
      case AXES -> applyAxes(event, attacker, victim, active);
      case ARCHERY -> applyArchery(event, attacker, victim, active);
      case UNARMED -> applyUnarmed(event, attacker, active);
      default -> {}
    }
  }

  private void applySwords(
      EntityDamageByEntityEvent event,
      Player attacker,
      LivingEntity victim,
      @Nullable ActiveAbility active) {
    var id = attacker.getUniqueId();
    int level = runtime.perkLevel(id, Skill.SWORDS);
    boolean serrated = active != null && "serrated_strikes".equals(active.id());
    if (runtime.isPerkActive(id, Skill.SWORDS, "swords_spec2_executioner")) {
      var maxHealthAttr = victim.getAttribute(Attribute.MAX_HEALTH);
      if (maxHealthAttr != null && victim.getHealth() <= maxHealthAttr.getValue() * 0.35) {
        event.setDamage(event.getDamage() * (1.12 + level / 8000.0));
      }
    }
    if (serrated
        || (runtime.isPerkActive(id, Skill.SWORDS, "swords_bleed")
            && runtime.context().random().nextDouble() < SkillPerks.bleedChance(level))) {
      scheduleBleed(victim, attacker, SkillPerks.bleedTicks(level));
    }
    if (serrated || (active != null && "whirlwind".equals(active.id()))) {
      cleaveNearbyMobs(attacker, victim, event.getDamage() * 0.4);
    }
  }

  private void applyAxes(
      EntityDamageByEntityEvent event,
      Player attacker,
      LivingEntity victim,
      @Nullable ActiveAbility active) {
    var id = attacker.getUniqueId();
    int level = runtime.perkLevel(id, Skill.AXES);
    if (runtime.isPerkActive(id, Skill.AXES, "axes_critical")
        && runtime.context().random().nextDouble() < SkillPerks.critChance(level)) {
      event.setDamage(event.getDamage() * 1.5);
    }
    if (runtime.isPerkActive(id, Skill.AXES, "axes_armor_impact")) {
      var armor = victim.getAttribute(Attribute.ARMOR);
      if (armor != null && armor.getValue() > 0) {
        event.setDamage(event.getDamage() * (1.0 + level / 5000.0));
      }
    }
    if (active != null && "skull_splitter".equals(active.id())) {
      cleaveNearbyMobs(attacker, victim, event.getDamage() * 0.4);
    }
  }

  private void applyArchery(
      EntityDamageByEntityEvent event,
      Player attacker,
      LivingEntity victim,
      @Nullable ActiveAbility active) {
    var id = attacker.getUniqueId();
    int level = runtime.perkLevel(id, Skill.ARCHERY);
    if (runtime.isPerkActive(id, Skill.ARCHERY, "archery_skill_shot")
        && attacker.getWorld().equals(victim.getWorld())) {
      var attackerLoc = attacker.getLocation();
      if (attackerLoc != null) {
        double distance = attackerLoc.distance(victim.getLocation());
        double distBonus = Math.min(0.15, distance * 0.005);
        event.setDamage(event.getDamage() * (1.0 + distBonus));
      }
    }
    if (active != null && "focus_shot".equals(active.id())) {
      event.setDamage(event.getDamage() * 1.25);
    }
    if (runtime.isPerkActive(id, Skill.ARCHERY, "archery_daze")
        && runtime.context().random().nextDouble() < level / 5000.0) {
      victim.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, 60, 1, false, false));
    }
  }

  private void applyUnarmed(
      EntityDamageByEntityEvent event, Player attacker, @Nullable ActiveAbility active) {
    var id = attacker.getUniqueId();
    int level = runtime.perkLevel(id, Skill.UNARMED);
    if (runtime.isPerkActive(id, Skill.UNARMED, "unarmed_iron_arm")) {
      event.setDamage(event.getDamage() + 1.0 + level / 250.0);
    }
    if (active != null && "berserk".equals(active.id())) {
      event.setDamage(event.getDamage() * 1.35);
    }
  }

  private void handlePetAttack(
      EntityDamageByEntityEvent event, Tameable pet, Player owner, LivingEntity victim) {
    if (!runtime.survival(owner)) {
      return;
    }
    var id = owner.getUniqueId();
    int level = runtime.perkLevel(id, Skill.TAMING);
    double multiplier = SkillPerks.combatDamageMultiplier(level);
    if (runtime.isPerkActive(id, Skill.TAMING, "taming_spec1_pack_leader")) {
      multiplier += 0.08 + level / 8000.0;
    }
    event.setDamage(event.getDamage() * multiplier);
    if (runtime.isPerkActive(id, Skill.TAMING, "taming_gore")
        && runtime.context().random().nextDouble() < SkillPerks.bleedChance(level)) {
      scheduleBleed(victim, owner, SkillPerks.bleedTicks(level));
    }
    healPetOnAttack(pet, id);
  }

  private void healPetOnAttack(Tameable pet, UUID ownerId) {
    if (!runtime.isPerkActive(ownerId, Skill.TAMING, "taming_spec1_houndmaster")) {
      return;
    }
    var maxHealth = pet.getAttribute(Attribute.MAX_HEALTH);
    if (maxHealth != null && pet.getHealth() < maxHealth.getValue()) {
      pet.setHealth(Math.min(maxHealth.getValue(), pet.getHealth() + 1.0));
    }
  }

  private void handlePetDefense(EntityDamageByEntityEvent event, Player owner) {
    if (event.getDamager() instanceof Player || !runtime.survival(owner)) {
      return;
    }
    var id = owner.getUniqueId();
    if (runtime.isPerkActive(id, Skill.TAMING, "taming_spec1_beast_warden")) {
      double reduction = 0.10 + runtime.perkLevel(id, Skill.TAMING) / 8000.0;
      event.setDamage(event.getDamage() * Math.max(0.25, 1.0 - reduction));
    }
  }

  private static boolean weaponHit(EntityDamageByEntityEvent event) {
    return switch (event.getCause()) {
      case ENTITY_ATTACK, ENTITY_SWEEP_ATTACK, PROJECTILE -> true;
      default -> false;
    };
  }

  private void handleDefensivePerks(EntityDamageByEntityEvent event, Player defender) {
    var attacker = resolvePlayerAttacker(event);
    var duel =
        attacker != null && weaponHit(event) && runtime.arenas.duelOpponent(defender, attacker);
    if (!duel && !runtime.combatEligible(defender)) {
      return;
    }
    var id = defender.getUniqueId();
    var mainHand = defender.getInventory().getItemInMainHand().getType();
    if (event.getDamager() instanceof Arrow arrow
        && (duel || !(arrow.getShooter() instanceof Player))
        && mainHand.isAir()
        && runtime.isPerkActive(id, Skill.UNARMED, "unarmed_arrow_deflect")
        && runtime.context().random().nextDouble()
            < runtime.perkLevel(id, Skill.UNARMED) / 4000.0) {
      event.setCancelled(true);
      return;
    }
    if (event.getDamager() instanceof Mob attackerMob
        && mainHand.name().endsWith("_SWORD")
        && runtime.isPerkActive(id, Skill.SWORDS, "swords_counter")
        && runtime.context().random().nextDouble() < runtime.perkLevel(id, Skill.SWORDS) / 5000.0) {
      dealGuardedDamage(attackerMob, event.getDamage() * 0.30, defender);
    }
  }

  private void cleaveNearbyMobs(Player attacker, LivingEntity primary, double splashDamage) {
    if (splashDamage <= 0) {
      return;
    }
    boolean inArena = runtime.inArena(attacker);
    for (var entity : primary.getNearbyEntities(AOE_RADIUS, AOE_RADIUS, AOE_RADIUS)) {
      if (!(entity instanceof LivingEntity nearby) || nearby.equals(primary)) continue;
      boolean eligible =
          primary instanceof Player
              ? nearby instanceof Player other && runtime.arenas.duelOpponent(attacker, other)
              : !(nearby instanceof Player) && !ineligibleMob(nearby, inArena);
      if (eligible) {
        dealGuardedDamage(nearby, splashDamage, attacker);
      }
    }
  }

  private void scheduleBleed(LivingEntity victim, Player source, int ticks) {
    var sourceRevision = runtime.revision(source.getUniqueId());
    var sourceLife = runtime.arenas.duel(source.getUniqueId());
    var victimLife = runtime.arenas.duel(victim.getUniqueId());
    var remaining = new AtomicInteger(ticks);
    var holder = new com.shepherdjerred.thestorm.core.schedule.Cancellable[1];
    holder[0] =
        runtime
            .context()
            .scheduler()
            .repeatOnMainThread(
                Duration.ofSeconds(1),
                Duration.ofSeconds(1),
                () -> {
                  if (!victim.isValid()
                      || !source.isOnline()
                      || source.isDead()
                      || sourceRevision != runtime.revision(source.getUniqueId())
                      || victim.isDead()
                      || remaining.decrementAndGet() < 0
                      || !sourceLife.equals(runtime.arenas.duel(source.getUniqueId()))
                      || !victimLife.equals(runtime.arenas.duel(victim.getUniqueId()))
                      || (victim instanceof Player other
                          && !runtime.arenas.duelOpponent(source, other))) {
                    if (holder[0] != null) {
                      holder[0].cancel();
                    }
                    return;
                  }
                  dealGuardedDamage(victim, 1.0, source);
                });
  }

  private void dealGuardedDamage(LivingEntity target, double amount, Player source) {
    applyingBonusDamage = true;
    try {
      target.damage(amount, source);
    } finally {
      applyingBonusDamage = false;
    }
  }

  private void tryArrowRetrieval(Player killer) {
    var id = killer.getUniqueId();
    if (!runtime.isPerkActive(id, Skill.ARCHERY, "archery_arrow_retrieval")) {
      return;
    }
    if (runtime.context().random().nextDouble()
        < SkillPerks.arrowRetrievalChance(runtime.perkLevel(id, Skill.ARCHERY))) {
      if (runtime.survival(killer)) SkillReturns.ARROW.give(killer, 1);
      else if (killer.getInventory().firstEmpty() != -1) {
        killer
            .getInventory()
            .setItem(killer.getInventory().firstEmpty(), ItemStack.of(Material.ARROW));
      }
    }
  }

  private @Nullable Player resolveKiller(LivingEntity victim, Hit hit) {
    var direct = victim.getKiller();
    if (direct != null && direct.getUniqueId().equals(hit.playerId())) {
      return direct;
    }
    if (hit.skill() == Skill.TAMING) {
      return runtime.context().plugin().getServer().getPlayer(hit.playerId());
    }
    return null;
  }

  static @Nullable Player resolvePlayerAttacker(EntityDamageByEntityEvent event) {
    if (event.getDamager() instanceof Player player) {
      return player;
    }
    if (event.getDamager() instanceof Projectile projectile
        && projectile.getShooter() instanceof Player shooter) {
      return shooter;
    }
    return null;
  }

  static boolean ineligibleMob(LivingEntity victim) {
    return ineligibleMob(victim, false);
  }

  static boolean ineligibleMob(LivingEntity victim, boolean playerInArena) {
    if (!(victim instanceof Mob) || victim.getScoreboardTags().contains(QUEST_SPAWNED_TAG)) {
      return true;
    }
    if (isArenaEntity(victim)) {
      return !playerInArena;
    }
    if (playerInArena) return true;
    var reason = victim.getEntitySpawnReason();
    return reason == null || FARMED_SPAWNS.contains(reason.name());
  }

  static boolean isArenaEntity(LivingEntity victim) {
    return victim.getScoreboardTags().contains(ARENA_ENTITY_TAG)
        || victim.getPersistentDataContainer().has(ARENA_ENTITY_KEY);
  }
}
