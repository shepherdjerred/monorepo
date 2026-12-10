package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillPerks;
import java.time.Instant;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.WeakHashMap;
import org.bukkit.Material;
import org.bukkit.entity.Boat;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.enchantment.EnchantItemEvent;
import org.bukkit.event.entity.EntityAirChangeEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.world.LootGenerateEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.MerchantInventory;

/** Handles Arcana, Exploration, Seafaring, and Trading progression and perks. */
final class AdventureArcaneListener implements Listener {

  private static final int MAX_TRACKED_CHUNKS = 256;
  private static final long EXPLORATION_COOLDOWN_SECONDS = 5;
  private static final long SEAFARING_COOLDOWN_SECONDS = 5;
  private static final int MERCHANT_RESULT_SLOT = 2;

  private final SkillRuntime runtime;
  private final AbilityManager abilities;
  private final Map<UUID, Set<String>> visitedChunks = new HashMap<>();
  private final Map<UUID, Instant> lastExploration = new HashMap<>();
  private final Map<UUID, Instant> lastSeafaring = new HashMap<>();
  private final Map<LivingEntity, UUID> lastTridentHits = new WeakHashMap<>();

  AdventureArcaneListener(SkillRuntime runtime, AbilityManager abilities) {
    this.runtime = runtime;
    this.abilities = abilities;
    runtime.addQuitHook(this::cleanup);
  }

  private void cleanup(Player player) {
    var id = player.getUniqueId();
    visitedChunks.remove(id);
    lastExploration.remove(id);
    lastSeafaring.remove(id);
  }

  // --- Arcana ---

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onEnchant(EnchantItemEvent event) {
    var player = event.getEnchanter();
    if (!runtime.survival(player)) {
      return;
    }
    var id = player.getUniqueId();
    int level = runtime.perkLevel(id, Skill.ARCANA);
    int xp = runtime.config().xpValues().adventure().arcanaEnchant();
    if (runtime.isPerkActive(id, Skill.ARCANA, "arcana_xp_attunement")) {
      xp = (int) Math.round(xp * (1.0 + level / 4000.0));
    }
    runtime.award(
        player,
        Skill.ARCANA,
        xp,
        SkillRuntime.XpContext.at(Skill.ARCANA, event.getEnchantBlock().getLocation(), "enchant"));
    boolean insight =
        abilities
            .activeAbility(id, Skill.ARCANA)
            .map(a -> "enchanters_insight".equals(a.id()))
            .orElse(false);
    if (runtime.isPerkActive(id, Skill.ARCANA, "arcana_lapis_saver")) {
      double chance = (level / 2500.0) + (insight ? 0.25 : 0.0);
      if (runtime.context().random().nextDouble() < chance) {
        player
            .getInventory()
            .addItem(new ItemStack(Material.LAPIS_LAZULI, event.whichButton() + 1));
      }
    }
    if (runtime.isPerkActive(id, Skill.ARCANA, "arcana_spec1_enchanter")) {
      double chance = (0.10 + level / 6000.0) + (insight ? 0.20 : 0.0);
      if (runtime.context().random().nextDouble() < chance) {
        player.giveExpLevels(1);
      }
    }
  }

  // --- Exploration & Seafaring movement ---

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onMove(PlayerMoveEvent event) {
    var from = event.getFrom();
    var to = event.getTo();
    if (from.getBlockX() >> 4 == to.getBlockX() >> 4
        && from.getBlockZ() >> 4 == to.getBlockZ() >> 4) {
      return;
    }
    var player = event.getPlayer();
    if (!runtime.survival(player)) {
      return;
    }
    handleExplorationChunk(
        player, to.getWorld().getUID(), to.getBlockX() >> 4, to.getBlockZ() >> 4);
    if (player.isSwimming() || player.getVehicle() instanceof Boat) {
      handleSeafaringVoyage(player);
    }
  }

  private void handleExplorationChunk(Player player, UUID worldId, int chunkX, int chunkZ) {
    var id = player.getUniqueId();
    var now = runtime.context().time().instant();
    var prior = lastExploration.get(id);
    if (prior != null && now.isBefore(prior.plusSeconds(EXPLORATION_COOLDOWN_SECONDS))) {
      return;
    }
    var chunks = visitedChunks.computeIfAbsent(id, _ -> new LinkedHashSet<>());
    var key = worldId + ":" + chunkX + ":" + chunkZ;
    if (!chunks.add(key)) {
      return;
    }
    if (chunks.size() > MAX_TRACKED_CHUNKS) {
      var oldest = chunks.iterator().next();
      chunks.remove(oldest);
    }
    lastExploration.put(id, now);
    int xp = runtime.config().xpValues().adventure().travel().explorationChunk();
    runtime.award(
        player,
        Skill.EXPLORATION,
        xp,
        SkillRuntime.XpContext.at(Skill.EXPLORATION, player.getLocation(), "chunk_discovery"));
  }

  private void handleSeafaringVoyage(Player player) {
    var id = player.getUniqueId();
    var now = runtime.context().time().instant();
    var prior = lastSeafaring.get(id);
    if (prior != null && now.isBefore(prior.plusSeconds(SEAFARING_COOLDOWN_SECONDS))) {
      return;
    }
    lastSeafaring.put(id, now);
    int xp = runtime.config().xpValues().adventure().travel().seafaringVoyage();
    runtime.award(
        player,
        Skill.SEAFARING,
        xp,
        SkillRuntime.XpContext.at(Skill.SEAFARING, player.getLocation(), "voyage"));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onLootGenerate(LootGenerateEvent event) {
    if (event.getEntity() instanceof Player player && runtime.survival(player)) {
      int xp = runtime.config().xpValues().adventure().travel().explorationChunk() * 2;
      runtime.award(
          player,
          Skill.EXPLORATION,
          xp,
          SkillRuntime.XpContext.at(
              Skill.EXPLORATION, event.getLootContext().getLocation(), "loot_chest"));
    }
  }

  // --- Seafaring combat & breathing ---

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onTridentDamage(EntityDamageByEntityEvent event) {
    if (!(event.getEntity() instanceof LivingEntity victim)
        || victim instanceof Player
        || CombatListener.ineligibleMob(victim)) {
      return;
    }
    var attacker = CombatListener.resolvePlayerAttacker(event);
    if (attacker == null
        || !runtime.survival(attacker)
        || !SkillActivities.isTridentAttack(event, attacker.getInventory().getItemInMainHand())) {
      return;
    }
    var id = attacker.getUniqueId();
    int level = runtime.perkLevel(id, Skill.SEAFARING);
    double multiplier = SkillPerks.combatDamageMultiplier(level);
    if (runtime.isPerkActive(id, Skill.SEAFARING, "seafaring_spec2_tidecaller")) {
      multiplier += 0.12 + level / 6000.0;
    }
    event.setDamage(event.getDamage() * multiplier);
    lastTridentHits.put(victim, id);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onTridentKill(EntityDeathEvent event) {
    var victim = event.getEntity();
    var attackerId = lastTridentHits.remove(victim);
    var killer = victim.getKiller();
    if (attackerId == null
        || killer == null
        || !killer.getUniqueId().equals(attackerId)
        || !runtime.survival(killer)
        || CombatListener.ineligibleMob(victim)) {
      return;
    }
    int xp = SkillActivities.mobExperience(victim, runtime.config());
    runtime.award(
        killer,
        Skill.SEAFARING,
        xp,
        SkillRuntime.XpContext.combat(Skill.SEAFARING, victim, "trident_kill"));
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onAirChange(EntityAirChangeEvent event) {
    if (!(event.getEntity() instanceof Player player)
        || !runtime.survival(player)
        || event.getAmount() >= player.getRemainingAir()) {
      return;
    }
    var id = player.getUniqueId();
    if (!runtime.isPerkActive(id, Skill.SEAFARING, "seafaring_lung_capacity")) {
      return;
    }
    double mult = SkillPerks.seafaringBreathMultiplier(runtime.perkLevel(id, Skill.SEAFARING));
    double skipChance = 1.0 - (1.0 / mult);
    if (runtime.context().random().nextDouble() < skipChance) {
      event.setCancelled(true);
    }
  }

  // --- Trading ---

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onMerchantTrade(InventoryClickEvent event) {
    if (!(event.getInventory() instanceof MerchantInventory)
        || event.getRawSlot() != MERCHANT_RESULT_SLOT
        || !(event.getWhoClicked() instanceof Player player)
        || !runtime.survival(player)) {
      return;
    }
    var current = event.getCurrentItem();
    if (current == null || current.getType().isAir()) {
      return;
    }
    var id = player.getUniqueId();
    int xp = runtime.config().xpValues().adventure().travel().tradingDeal();
    runtime.award(
        player,
        Skill.TRADING,
        xp,
        SkillRuntime.XpContext.at(Skill.TRADING, player.getLocation(), "trade"));
    if (runtime.isPerkActive(id, Skill.TRADING, "trading_haggler")
        && runtime.context().random().nextDouble()
            < SkillPerks.tradingDiscountFraction(runtime.perkLevel(id, Skill.TRADING))) {
      player.getInventory().addItem(new ItemStack(Material.EMERALD, 1));
    }
  }
}
