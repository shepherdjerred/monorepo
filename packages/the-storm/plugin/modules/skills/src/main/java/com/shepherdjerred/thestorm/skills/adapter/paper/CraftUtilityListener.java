package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.item.CustomItems;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillSay;
import com.shepherdjerred.thestorm.skills.app.BlockPosition;
import com.shepherdjerred.thestorm.skills.domain.RepairRules;
import com.shepherdjerred.thestorm.skills.domain.SalvageRules;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillPerks;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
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
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.event.player.PlayerItemMendEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.Damageable;
import org.bukkit.inventory.meta.EnchantmentStorageMeta;

/** Handles Acrobatics, Repair, Salvage, and Cooking progression and perks. */
final class CraftUtilityListener implements Listener {

  private final SkillRuntime runtime;
  private final AbilityManager abilities;
  private final Map<UUID, Instant> lastAcrobatics = new HashMap<>();
  private final Map<BlockPosition, UUID> campfireOwners = new HashMap<>();

  CraftUtilityListener(SkillRuntime runtime, AbilityManager abilities) {
    this.runtime = runtime;
    this.abilities = abilities;
    runtime.addQuitHook(player -> lastAcrobatics.remove(player.getUniqueId()));
  }

  // --- Acrobatics ---

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onFall(EntityDamageEvent event) {
    if (event.getCause() != EntityDamageEvent.DamageCause.FALL
        || !(event.getEntity() instanceof Player player)
        || !runtime.combatEligible(player)) {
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
                Component.text(SkillsCopy.gameplayGracefulRoll(), NamedTextColor.AQUA),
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
        || !runtime.combatEligible(player)) {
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
        || !runtime.combatEligible(player)) {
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
    if (event.useItemInHand() == org.bukkit.event.Event.Result.DENY
        || event.getAction() != Action.RIGHT_CLICK_BLOCK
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
    if (ingredient.isEmpty()
        || supplies.getType() != ingredient.orElseThrow()
        || CustomItems.isCustom(supplies)
        || CustomItems.isPersonal(tool)
        || CustomItems.isRestricted(tool)
        || (CustomItems.isCustom(tool) && !runtime.isStormItem(tool))) {
      return;
    }
    if (!(tool.getItemMeta() instanceof Damageable damaged) || damaged.getDamage() <= 0) {
      return;
    }
    var id = player.getUniqueId();
    if (runtime.isStormItem(tool)
        && !SalvageRules.canRepairStormItem(runtime.level(id, Skill.REPAIR))) {
      var required = SalvageRules.STORM_REPAIR_MIN_LEVEL;
      player.sendMessage(SkillSay.error(SkillsCopy.gameplayStormRepairLocked(required)));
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
    OffHandItems.consumeOne(player, supplies);
    event.setCancelled(true);
    runtime.award(player, Skill.REPAIR, repaired, SkillRuntime.XpContext.of(Skill.REPAIR, "anvil"));
    player.sendMessage(SkillSay.success(SkillsCopy.gameplayRepaired(repaired)));
  }

  private record SalvageQuote(int level, int recovered, double bookChance) {}

  private void handleGoldBlockSalvage(PlayerInteractEvent event) {
    var player = event.getPlayer();
    var tool = player.getInventory().getItemInMainHand();
    var specOpt = SalvageMaterials.spec(tool.getType());
    if (specOpt.isEmpty() || (CustomItems.isCustom(tool) && !runtime.isStormItem(tool))) {
      return;
    }
    var id = player.getUniqueId();
    if (runtime.isStormItem(tool)
        && !SalvageRules.canSalvageStormItem(runtime.level(id, Skill.SALVAGE))) {
      var required = SalvageRules.STORM_SALVAGE_MIN_LEVEL;
      player.sendMessage(SkillSay.error(SkillsCopy.gameplayStormSalvageLocked(required)));
      event.setCancelled(true);
      return;
    }
    var spec = specOpt.orElseThrow();
    event.setCancelled(true);
    if (tool.getAmount() != 1 || CustomItems.isPersonal(tool) || CustomItems.isRestricted(tool))
      return;
    var quote = quote(player, tool, spec);
    if (quote.recovered() > 0
        && !runtime.isStormItem(tool)
        && tool.getEnchantments().isEmpty()
        && !tool.getItemMeta().hasCustomName()) {
      salvage(player, tool, spec, quote);
      return;
    }
    offerSalvage(player, java.util.Objects.requireNonNull(event.getClickedBlock()), spec, quote);
  }

  private void offerSalvage(
      Player player, org.bukkit.block.Block block, SalvageMaterials.Spec spec, SalvageQuote quote) {
    var id = player.getUniqueId();
    var tool = player.getInventory().getItemInMainHand();
    var slot = player.getInventory().getHeldItemSlot();
    var revision = runtime.revision(id);
    var expected = tool.clone();
    var name = tool.getItemMeta().customName();
    var label =
        name == null
            ? tool.getType().name()
            : net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText()
                .serialize(name);
    int damage = tool.getItemMeta() instanceof Damageable damaged ? damaged.getDamage() : 0;
    var description =
        SkillsCopy.salvageDetail(
            label,
            tool.getType().getMaxDurability() - damage,
            tool.getType().getMaxDurability(),
            tool.getEnchantments());
    var bodyText =
        SkillsCopy.salvageBody(
            description,
            quote.recovered(),
            spec.ingredient().name(),
            Math.round(quote.bookChance() * 10000.0) / 100.0);
    var text =
        new com.shepherdjerred.thestorm.core.ui.dialog.DialogText(
            SkillsCopy.salvageTitle(), bodyText, SkillsCopy.salvageConfirm());
    new com.shepherdjerred.thestorm.core.ui.dialog.Dialogs(
            player.getServer(), runtime.context().scheduler(), Duration.ofSeconds(20))
        .confirm(
            player,
            text,
            online -> {
              var held = online.getInventory().getItemInMainHand();
              if (online.getEntityId() == player.getEntityId()
                  && runtime.survival(online)
                  && !online.isDead()
                  && runtime.revision(id) == revision
                  && online.getInventory().getHeldItemSlot() == slot
                  && expected.equals(held)
                  && block.getWorld().equals(online.getWorld())
                  && block
                          .getLocation()
                          .toCenterLocation()
                          .distanceSquared(((org.bukkit.entity.Entity) online).getLocation())
                      <= 36
                  && block.getType() == Material.GOLD_BLOCK
                  && quote.equals(quote(online, held, spec))) {
                salvage(online, held, spec, quote);
              }
            },
            _ -> {});
  }

  private SalvageQuote quote(Player player, ItemStack tool, SalvageMaterials.Spec spec) {
    var id = player.getUniqueId();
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
    boolean boosted =
        abilities
            .activeAbility(id, Skill.SALVAGE)
            .map(a -> "precision_strip".equals(a.id()))
            .orElse(false);
    double bookChance =
        !tool.getEnchantments().isEmpty()
                && runtime.isPerkActive(id, Skill.SALVAGE, "salvage_arcane")
            ? SalvageRules.bookExtractionChance(level, boosted)
            : 0;
    return new SalvageQuote(level, recovered, bookChance);
  }

  private void salvage(
      Player player, ItemStack tool, SalvageMaterials.Spec spec, SalvageQuote quote) {
    int recovered = quote.recovered();
    if (quote.bookChance() > 0 && recovered > 0 && player.getInventory().firstEmpty() < 0) {
      player.sendMessage(Component.text(SkillsCopy.salvageSpace()));
      return;
    }
    var enchantments = Map.copyOf(tool.getEnchantments());
    player.getInventory().setItemInMainHand(null);
    if (recovered > 0) {
      giveOrDrop(player, new ItemStack(spec.ingredient(), recovered));
    }
    extractArcaneSalvageBook(player, quote.level(), enchantments);
    int xp = runtime.config().xpValues().craft().salvageItem();
    runtime.award(player, Skill.SALVAGE, xp, SkillRuntime.XpContext.of(Skill.SALVAGE, "salvage"));
    player.sendMessage(
        SkillSay.success(
            SkillsCopy.gameplaySalvaged(
                recovered, spec.ingredient().name().toLowerCase(Locale.ROOT))));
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
