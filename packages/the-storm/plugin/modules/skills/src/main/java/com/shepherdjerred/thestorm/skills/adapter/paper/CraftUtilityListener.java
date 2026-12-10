package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.app.BlockPosition;
import com.shepherdjerred.thestorm.skills.domain.RepairRules;
import com.shepherdjerred.thestorm.skills.domain.SalvageRules;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillPerks;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.BrewingStand;
import org.bukkit.block.Furnace;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockCookEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityExhaustionEvent;
import org.bukkit.event.inventory.BrewEvent;
import org.bukkit.event.inventory.FurnaceBurnEvent;
import org.bukkit.event.inventory.FurnaceExtractEvent;
import org.bukkit.event.inventory.FurnaceSmeltEvent;
import org.bukkit.event.inventory.FurnaceStartSmeltEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.event.player.PlayerItemMendEvent;
import org.bukkit.inventory.BrewerInventory;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.FurnaceInventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.Damageable;
import org.bukkit.inventory.meta.EnchantmentStorageMeta;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/** Handles Acrobatics, Repair, Salvage, Smelting, Alchemy, and Cooking progression and perks. */
final class CraftUtilityListener implements Listener {

  private final SkillRuntime runtime;
  private final AbilityManager abilities;
  private final NamespacedKey furnaceOwnerKey;
  private final NamespacedKey brewerOwnerKey;
  private final Map<UUID, Instant> lastAcrobatics = new HashMap<>();
  private final Map<BlockPosition, UUID> campfireOwners = new HashMap<>();

  CraftUtilityListener(SkillRuntime runtime, AbilityManager abilities) {
    this.runtime = runtime;
    this.abilities = abilities;
    this.furnaceOwnerKey = new NamespacedKey(runtime.context().plugin(), "skills_furnace_owner");
    this.brewerOwnerKey = new NamespacedKey(runtime.context().plugin(), "skills_brewer_owner");
    runtime.addQuitHook(player -> lastAcrobatics.remove(player.getUniqueId()));
  }

  // --- Acrobatics ---

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onFall(EntityDamageEvent event) {
    if (event.getCause() != EntityDamageEvent.DamageCause.FALL
        || !(event.getEntity() instanceof Player player)
        || !runtime.survival(player)) {
      return;
    }
    var id = player.getUniqueId();
    int level = runtime.perkLevel(id, Skill.ACROBATICS);
    if (level > 0) {
      event.setDamage(event.getDamage() * SkillPerks.fallDamageMultiplier(level));
    }
    if (runtime.isPerkActive(id, Skill.ACROBATICS, "acrobatics_roll")) {
      double chance = SkillPerks.rollChance(level) * (player.isSneaking() ? 2.0 : 1.0);
      if (runtime.context().random().nextDouble() < Math.min(1.0, chance)) {
        event.setDamage(event.getDamage() * 0.5);
        runtime
            .hud()
            .showAbilityCue(
                player,
                Component.text("Graceful Roll softened your fall", NamedTextColor.AQUA),
                Duration.ofSeconds(2));
        runtime.fx().onGracefulRoll(player);
      }
    }
    var now = runtime.context().time().instant();
    var prior = lastAcrobatics.get(id);
    if (event.getFinalDamage() > 0
        && (prior == null
            || !now.isBefore(prior.plusSeconds(runtime.config().acrobaticsCooldownSeconds())))) {
      lastAcrobatics.put(id, now);
      int xp = runtime.config().xpValues().adventure().acrobaticsRoll();
      runtime.award(
          player,
          Skill.ACROBATICS,
          xp,
          SkillRuntime.XpContext.at(Skill.ACROBATICS, player.getLocation(), "fall"));
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onMobDodge(EntityDamageByEntityEvent event) {
    if (!(event.getEntity() instanceof Player player)
        || !(event.getDamager() instanceof Mob)
        || !runtime.survival(player)) {
      return;
    }
    var id = player.getUniqueId();
    if (!runtime.isPerkActive(id, Skill.ACROBATICS, "acrobatics_dodge")) {
      return;
    }
    double chance = SkillPerks.dodgeChance(runtime.perkLevel(id, Skill.ACROBATICS));
    if (abilities.activeAbility(id, Skill.ACROBATICS).isPresent()) {
      chance = Math.min(0.60, chance + 0.15);
    }
    if (runtime.context().random().nextDouble() < chance) {
      event.setDamage(event.getDamage() * 0.5);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onExhaustion(EntityExhaustionEvent event) {
    if (event.getExhaustionReason() != EntityExhaustionEvent.ExhaustionReason.SPRINT
        || !(event.getEntity() instanceof Player player)
        || !runtime.survival(player)) {
      return;
    }
    var id = player.getUniqueId();
    if (runtime.isPerkActive(id, Skill.ACROBATICS, "acrobatics_feather_step")) {
      double reduction = runtime.perkLevel(id, Skill.ACROBATICS) / 4000.0;
      event.setExhaustion((float) (event.getExhaustion() * Math.max(0.25, 1.0 - reduction)));
    }
  }

  // --- Repair & Salvage & Campfire tracking ---

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onMend(PlayerItemMendEvent event) {
    if (runtime.survival(event.getPlayer()) && event.getRepairAmount() > 0) {
      runtime.award(
          event.getPlayer(),
          Skill.REPAIR,
          Math.min(100, event.getRepairAmount()),
          SkillRuntime.XpContext.of(Skill.REPAIR, "mending"));
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onBlockInteract(PlayerInteractEvent event) {
    if (event.getAction() != Action.RIGHT_CLICK_BLOCK
        || event.getHand() != EquipmentSlot.HAND
        || !runtime.survival(event.getPlayer())
        || event.getClickedBlock() == null) {
      return;
    }
    var type = event.getClickedBlock().getType();
    if (type == Material.IRON_BLOCK) {
      handleIronBlockRepair(event);
    } else if (type == Material.GOLD_BLOCK) {
      handleGoldBlockSalvage(event);
    } else if (type == Material.CAMPFIRE || type == Material.SOUL_CAMPFIRE) {
      campfireOwners.put(
          SkillRuntime.position(event.getClickedBlock()), event.getPlayer().getUniqueId());
    }
  }

  private void handleIronBlockRepair(PlayerInteractEvent event) {
    var player = event.getPlayer();
    var tool = player.getInventory().getItemInMainHand();
    var ingredient = RepairMaterials.ingredient(tool.getType());
    var supplies = player.getInventory().getItemInOffHand();
    if (ingredient.isEmpty() || supplies.getType() != ingredient.orElseThrow()) {
      return;
    }
    if (!(tool.getItemMeta() instanceof Damageable damaged) || damaged.getDamage() <= 0) {
      return;
    }
    var id = player.getUniqueId();
    if (runtime.isStormItem(tool)
        && !SalvageRules.canRepairStormItem(runtime.level(id, Skill.REPAIR))) {
      player.sendMessage(
          Component.text(
              "Storm-tier repair requires Repair level "
                  + SalvageRules.STORM_REPAIR_MIN_LEVEL
                  + "."));
      event.setCancelled(true);
      return;
    }
    int level = runtime.perkLevel(id, Skill.REPAIR);
    int base = RepairRules.amount(tool.getType().getMaxDurability(), level);
    boolean fieldMend =
        abilities
            .activeAbility(id, Skill.REPAIR)
            .map(a -> "field_mend".equals(a.id()))
            .orElse(false);
    double superChance = (level / 4000.0) + (fieldMend ? 0.20 : 0.0);
    if (runtime.isPerkActive(id, Skill.REPAIR, "repair_super_repair")
        && runtime.context().random().nextDouble() < superChance) {
      base *= 2;
    }
    int repaired = Math.min(damaged.getDamage(), base);
    damaged.setDamage(damaged.getDamage() - repaired);
    tool.setItemMeta(damaged);
    player.getInventory().setItemInMainHand(tool);
    consumeOneOffHand(player, supplies);
    event.setCancelled(true);
    runtime.award(player, Skill.REPAIR, repaired, SkillRuntime.XpContext.of(Skill.REPAIR, "anvil"));
    player.sendMessage(Component.text("Repaired " + repaired + " durability."));
  }

  private void handleGoldBlockSalvage(PlayerInteractEvent event) {
    var player = event.getPlayer();
    var tool = player.getInventory().getItemInMainHand();
    var specOpt = SalvageMaterials.spec(tool.getType());
    if (specOpt.isEmpty()) {
      return;
    }
    var id = player.getUniqueId();
    if (runtime.isStormItem(tool)
        && !SalvageRules.canSalvageStormItem(runtime.level(id, Skill.SALVAGE))) {
      player.sendMessage(
          Component.text(
              "Storm-tier salvage requires Salvage level "
                  + SalvageRules.STORM_SALVAGE_MIN_LEVEL
                  + "."));
      event.setCancelled(true);
      return;
    }
    var spec = specOpt.orElseThrow();
    int level = runtime.perkLevel(id, Skill.SALVAGE);
    int maxDurability = Math.max(1, tool.getType().getMaxDurability());
    int damage = tool.getItemMeta() instanceof Damageable dmg ? dmg.getDamage() : 0;
    int remaining = Math.max(0, maxDurability - damage);
    boolean scrappersRush =
        abilities
            .activeAbility(id, Skill.SALVAGE)
            .map(a -> "scrappers_rush".equals(a.id()))
            .orElse(false);
    int recovered =
        scrappersRush
            ? spec.baseCount()
            : SalvageRules.recoveredAmount(
                new SalvageRules.SalvageInput(spec.baseCount(), remaining, maxDurability, level));
    var enchantments = Map.copyOf(tool.getEnchantments());
    player.getInventory().setItemInMainHand(null);
    if (recovered > 0) {
      giveOrDrop(player, new ItemStack(spec.ingredient(), recovered));
    }
    extractArcaneSalvageBook(player, level, enchantments);
    event.setCancelled(true);
    int xp = runtime.config().xpValues().craft().salvageItem();
    runtime.award(player, Skill.SALVAGE, xp, SkillRuntime.XpContext.of(Skill.SALVAGE, "salvage"));
    player.sendMessage(
        Component.text(
            "Salvaged "
                + recovered
                + " "
                + spec.ingredient().name().toLowerCase(Locale.ROOT)
                + "."));
  }

  private void extractArcaneSalvageBook(
      Player player, int level, Map<org.bukkit.enchantments.Enchantment, Integer> enchantments) {
    if (enchantments.isEmpty()
        || !runtime.isPerkActive(player.getUniqueId(), Skill.SALVAGE, "salvage_arcane")) {
      return;
    }
    boolean boosted =
        abilities
            .activeAbility(player.getUniqueId(), Skill.SALVAGE)
            .map(a -> "precision_strip".equals(a.id()))
            .orElse(false);
    if (!SalvageRules.extractEnchantedBook(level, boosted, runtime.context().random())) {
      return;
    }
    var book = new ItemStack(Material.ENCHANTED_BOOK, 1);
    if (book.getItemMeta() instanceof EnchantmentStorageMeta meta) {
      int maxEnchants =
          runtime.isPerkActive(player.getUniqueId(), Skill.SALVAGE, "salvage_spec2_perfect_strip")
              ? 2
              : 1;
      int added = 0;
      for (var entry : enchantments.entrySet()) {
        meta.addStoredEnchant(entry.getKey(), entry.getValue(), true);
        if (++added >= maxEnchants) {
          break;
        }
      }
      book.setItemMeta(meta);
    }
    giveOrDrop(player, book);
  }

  // --- Smelting, Alchemy, Cooking ---

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onStationClick(InventoryClickEvent event) {
    if (!(event.getWhoClicked() instanceof Player player) || !runtime.survival(player)) {
      return;
    }
    var inv = event.getInventory();
    if (inv instanceof FurnaceInventory furnaceInv) {
      var furnace = furnaceInv.getHolder();
      if (furnace != null) {
        setOwner(furnace.getPersistentDataContainer(), furnaceOwnerKey, player.getUniqueId());
        furnace.update();
      }
    } else if (inv instanceof BrewerInventory brewerInv) {
      var stand = brewerInv.getHolder();
      if (stand != null) {
        setOwner(stand.getPersistentDataContainer(), brewerOwnerKey, player.getUniqueId());
        stand.update();
      }
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onFurnaceStartSmelt(FurnaceStartSmeltEvent event) {
    if (!(event.getBlock().getState() instanceof Furnace furnace)) {
      return;
    }
    for (var viewer : furnace.getInventory().getViewers()) {
      if (viewer instanceof Player player && runtime.survival(player)) {
        setOwner(furnace.getPersistentDataContainer(), furnaceOwnerKey, player.getUniqueId());
        furnace.update();
        return;
      }
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onFurnaceBurn(FurnaceBurnEvent event) {
    if (!(event.getBlock().getState() instanceof Furnace furnace)) {
      return;
    }
    var owner = resolveOwner(furnace.getPersistentDataContainer(), furnaceOwnerKey);
    if (owner == null || !runtime.survival(owner)) {
      return;
    }
    var id = owner.getUniqueId();
    if (runtime.isPerkActive(id, Skill.SMELTING, "smelting_fuel_efficiency")) {
      double bonus = 1.0 + runtime.perkLevel(id, Skill.SMELTING) / 2000.0;
      event.setBurnTime((int) Math.round(event.getBurnTime() * bonus));
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onFurnaceSmelt(FurnaceSmeltEvent event) {
    if (!(event.getBlock().getState() instanceof Furnace furnace)) {
      return;
    }
    var owner = resolveOwner(furnace.getPersistentDataContainer(), furnaceOwnerKey);
    if (owner == null || !runtime.survival(owner)) {
      return;
    }
    var result = event.getResult();
    var id = owner.getUniqueId();
    if (SkillActivities.isCookedFood(result.getType())) {
      int xp = runtime.config().xpValues().craft().cookingMeal();
      runtime.award(
          owner,
          Skill.COOKING,
          xp,
          SkillRuntime.XpContext.at(Skill.COOKING, event.getBlock().getLocation(), "furnace_cook"));
      if (runtime.isPerkActive(id, Skill.COOKING, "cooking_double_servings")
          && runtime.context().random().nextDouble()
              < SkillPerks.extraDropChance(runtime.perkLevel(id, Skill.COOKING))) {
        result.setAmount(Math.min(result.getMaxStackSize(), result.getAmount() + 1));
        event.setResult(result);
      }
      return;
    }
    int xp = runtime.config().xpValues().craft().smeltingItem();
    runtime.award(
        owner,
        Skill.SMELTING,
        xp,
        SkillRuntime.XpContext.at(Skill.SMELTING, event.getBlock().getLocation(), "smelt"));
    boolean molten =
        abilities
            .activeAbility(id, Skill.SMELTING)
            .map(a -> "molten_fortune".equals(a.id()))
            .orElse(false);
    double chance =
        SkillPerks.doubleSmeltChance(runtime.perkLevel(id, Skill.SMELTING)) + (molten ? 0.25 : 0.0);
    if (runtime.isPerkActive(id, Skill.SMELTING, "smelting_second_smelt")
        && runtime.context().random().nextDouble() < chance) {
      result.setAmount(Math.min(result.getMaxStackSize(), result.getAmount() + 1));
      event.setResult(result);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onFurnaceExtract(FurnaceExtractEvent event) {
    var player = event.getPlayer();
    if (!runtime.survival(player) || event.getItemAmount() <= 0) {
      return;
    }
    if (event.getBlock().getState() instanceof Furnace furnace) {
      var owner = resolveOwner(furnace.getPersistentDataContainer(), furnaceOwnerKey);
      if (owner != null && owner.getUniqueId().equals(player.getUniqueId())) {
        return;
      }
    }
    int count = Math.min(64, event.getItemAmount());
    if (SkillActivities.isCookedFood(event.getItemType())) {
      int xp = count * runtime.config().xpValues().craft().cookingMeal();
      runtime.award(
          player,
          Skill.COOKING,
          xp,
          SkillRuntime.XpContext.at(Skill.COOKING, event.getBlock().getLocation(), "extract_cook"));
    } else {
      int xp = count * runtime.config().xpValues().craft().smeltingItem();
      runtime.award(
          player,
          Skill.SMELTING,
          xp,
          SkillRuntime.XpContext.at(Skill.SMELTING, event.getBlock().getLocation(), "extract"));
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onBrew(BrewEvent event) {
    if (!(event.getBlock().getState() instanceof BrewingStand stand)) {
      return;
    }
    var owner = resolveBrewOwner(stand, event.getContents());
    if (owner == null || !runtime.survival(owner)) {
      return;
    }
    var id = owner.getUniqueId();
    int baseXp = runtime.config().xpValues().craft().alchemyBrew();
    if (runtime.isPerkActive(id, Skill.ALCHEMY, "alchemy_concoctions")) {
      baseXp = (int) Math.round(baseXp * (1.0 + runtime.perkLevel(id, Skill.ALCHEMY) / 4000.0));
    }
    runtime.award(
        owner,
        Skill.ALCHEMY,
        baseXp,
        SkillRuntime.XpContext.at(Skill.ALCHEMY, event.getBlock().getLocation(), "brew"));
    if (runtime.isPerkActive(id, Skill.ALCHEMY, "alchemy_spec1_distiller")
        && runtime.context().random().nextDouble()
            < 0.08 + runtime.perkLevel(id, Skill.ALCHEMY) / 8000.0) {
      dropBonusPotion(event);
    }
  }

  private void dropBonusPotion(BrewEvent event) {
    for (var result : event.getResults()) {
      if (result != null && !result.getType().isAir()) {
        event
            .getBlock()
            .getWorld()
            .dropItemNaturally(event.getBlock().getLocation().add(0.5, 1.0, 0.5), result.clone());
        return;
      }
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onBlockCook(BlockCookEvent event) {
    var block = event.getBlock();
    if (block.getType() != Material.CAMPFIRE && block.getType() != Material.SOUL_CAMPFIRE) {
      return;
    }
    var ownerId = campfireOwners.get(SkillRuntime.position(block));
    if (ownerId == null) {
      return;
    }
    var owner = runtime.context().plugin().getServer().getPlayer(ownerId);
    if (owner != null && runtime.survival(owner)) {
      int xp = runtime.config().xpValues().craft().cookingMeal();
      runtime.award(
          owner,
          Skill.COOKING,
          xp,
          SkillRuntime.XpContext.at(Skill.COOKING, block.getLocation(), "campfire"));
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onConsumeCookedFood(PlayerItemConsumeEvent event) {
    var player = event.getPlayer();
    if (!runtime.survival(player) || !SkillActivities.isCookedFood(event.getItem().getType())) {
      return;
    }
    var id = player.getUniqueId();
    if (runtime.isPerkActive(id, Skill.COOKING, "cooking_hearty_meals")) {
      float bonus = (float) SkillPerks.cookingSaturationBonus(runtime.perkLevel(id, Skill.COOKING));
      player.setSaturation(Math.min(player.getFoodLevel(), player.getSaturation() + bonus));
    }
  }

  private @Nullable Player resolveBrewOwner(BrewingStand stand, BrewerInventory contents) {
    var fromPdc = resolveOwner(stand.getPersistentDataContainer(), brewerOwnerKey);
    if (fromPdc != null) {
      return fromPdc;
    }
    for (var viewer : contents.getViewers()) {
      if (viewer instanceof Player player) {
        return player;
      }
    }
    return null;
  }

  private static void setOwner(PersistentDataContainer pdc, NamespacedKey key, UUID playerId) {
    pdc.set(key, PersistentDataType.STRING, playerId.toString());
  }

  private @Nullable Player resolveOwner(PersistentDataContainer pdc, NamespacedKey key) {
    var raw = pdc.get(key, PersistentDataType.STRING);
    if (raw == null) {
      return null;
    }
    try {
      return runtime.context().plugin().getServer().getPlayer(UUID.fromString(raw));
    } catch (IllegalArgumentException ignored) {
      return null;
    }
  }

  private static void consumeOneOffHand(Player player, ItemStack supplies) {
    if (supplies.getAmount() <= 1) {
      player.getInventory().setItemInOffHand(null);
    } else {
      supplies.setAmount(supplies.getAmount() - 1);
      player.getInventory().setItemInOffHand(supplies);
    }
  }

  private static void giveOrDrop(Player player, ItemStack item) {
    var overflow = player.getInventory().addItem(item);
    var loc = player.getLocation();
    if (loc == null) {
      return;
    }
    for (var remaining : overflow.values()) {
      player.getWorld().dropItemNaturally(loc, remaining);
    }
  }
}
