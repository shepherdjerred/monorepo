package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.item.CustomItems;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillPerks;
import java.util.UUID;
import org.bukkit.NamespacedKey;
import org.bukkit.block.BrewingStand;
import org.bukkit.block.Furnace;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.BrewEvent;
import org.bukkit.event.inventory.FurnaceBurnEvent;
import org.bukkit.event.inventory.FurnaceExtractEvent;
import org.bukkit.event.inventory.FurnaceSmeltEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.inventory.BrewerInventory;
import org.bukkit.inventory.FurnaceInventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/** Tracks furnace and brewing inputs and awards each completed operation once. */
final class MachineSkillListener implements Listener {
  private final SkillRuntime runtime;
  private final AbilityManager abilities;
  private final NamespacedKey furnaceOwnerKey;
  private final NamespacedKey brewerOwnerKey;
  private final NamespacedKey paidOutput;

  MachineSkillListener(SkillRuntime runtime, AbilityManager abilities) {
    this.runtime = runtime;
    this.abilities = abilities;
    this.furnaceOwnerKey = new NamespacedKey(runtime.context().plugin(), "skills_furnace_input");
    this.paidOutput = new NamespacedKey(runtime.context().plugin(), "skills_paid_output");
    this.brewerOwnerKey = new NamespacedKey(runtime.context().plugin(), "skills_brewer_input");
  }

  // --- Smelting, Alchemy, Cooking ---

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onStationClick(InventoryClickEvent event) {
    if (!(event.getWhoClicked() instanceof Player player) || !runtime.survival(player)) {
      return;
    }
    var inv = event.getInventory();
    int input = inv instanceof FurnaceInventory ? 0 : 3;
    if (!(inv instanceof FurnaceInventory || inv instanceof BrewerInventory)) return;
    if (event.getRawSlot() != input && !event.isShiftClick()) return;
    observeInput(inv, input, player);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onStationDrag(org.bukkit.event.inventory.InventoryDragEvent event) {
    var inv = event.getInventory();
    if (!(event.getWhoClicked() instanceof Player player) || !runtime.survival(player)) return;
    if (!(inv instanceof FurnaceInventory || inv instanceof BrewerInventory)) return;
    int input = inv instanceof FurnaceInventory ? 0 : 3;
    if (event.getRawSlots().contains(input)) observeInput(inv, input, player);
  }

  private void observeInput(org.bukkit.inventory.Inventory inv, int input, Player player) {
    var before = inv.getItem(input);
    var original = before == null ? ItemStack.empty() : before.clone();
    var id = player.getUniqueId();
    var revision = runtime.revision(id);
    runtime
        .context()
        .scheduler()
        .runOnMainThread(() -> {
          if (!player.isOnline() || !runtime.survival(player) || revision != runtime.revision(id))
            return;
          var now = inv.getItem(input);
          int count =
              now == null || now.isEmpty() || CustomItems.isCustom(now) ? 0 : now.getAmount();
          int retained = original.isSimilar(now) ? Math.min(original.getAmount(), count) : 0;
          if (count != original.getAmount() || retained != count) {
            markInput(inv, id, retained, count);
          }
        });
  }

  private void markInput(
      org.bukkit.inventory.Inventory inventory, UUID id, int retained, int count) {
    var holder = inventory.getHolder();
    if (holder instanceof Furnace furnace) {
      setOwner(
          furnace.getPersistentDataContainer(),
          furnaceOwnerKey,
          new Contribution(id, retained, count));
      furnace.update();
    } else if (holder instanceof BrewingStand stand) {
      setOwner(
          stand.getPersistentDataContainer(),
          brewerOwnerKey,
          new Contribution(id, retained, count));
      stand.update();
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
    if (CustomItems.isCustom(event.getSource())
        || CustomItems.isCustom(event.getResult())
        || !(event.getBlock().getState() instanceof Furnace furnace)) {
      return;
    }
    var owner = resolveOwner(furnace.getPersistentDataContainer(), furnaceOwnerKey);
    if (owner == null || !runtime.survival(owner)) {
      return;
    }
    var result = event.getResult();
    var id = owner.getUniqueId();
    if (SkillActivities.isCookedFood(result.getType())) {

      if (runtime.isPerkActive(id, Skill.COOKING, "cooking_double_servings")
          && runtime.context().random().nextDouble()
              < SkillPerks.extraDropChance(runtime.perkLevel(id, Skill.COOKING))) {
        result.setAmount(Math.min(result.getMaxStackSize(), result.getAmount() + 1));
        event.setResult(result);
      }
      return;
    }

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
  void creditSmelt(FurnaceSmeltEvent event) {
    if (CustomItems.isCustom(event.getSource())
        || CustomItems.isCustom(event.getResult())
        || !(event.getBlock().getState() instanceof Furnace furnace)) return;
    var data = furnace.getPersistentDataContainer();
    var owner = resolveOwner(data, furnaceOwnerKey);
    consume(data, furnaceOwnerKey);
    // Hoppers can roll a transfer back after InventoryMoveItemEvent. Reconcile against
    // actual output before each refill, including anonymous smelts, never a proposed transfer.
    var stored = furnace.getInventory().getResult();
    int alreadyPaid =
        Math.min(
            stored == null ? 0 : stored.getAmount(),
            data.getOrDefault(paidOutput, PersistentDataType.INTEGER, 0));
    if (owner == null || !runtime.survival(owner)) {
      data.set(paidOutput, PersistentDataType.INTEGER, alreadyPaid);
    } else {
      var result = event.getResult();
      data.set(paidOutput, PersistentDataType.INTEGER, alreadyPaid + result.getAmount());
      var cooking = SkillActivities.isCookedFood(result.getType());
      var skill = cooking ? Skill.COOKING : Skill.SMELTING;
      var craft = runtime.config().xpValues().craft();
      runtime.award(
          owner,
          skill,
          cooking ? craft.cookingMeal() : craft.smeltingItem(),
          SkillRuntime.XpContext.at(
              skill, event.getBlock().getLocation(), cooking ? "furnace_cook" : "smelt"));
    }
    furnace.update();
  }

  private int takeCredit(Furnace furnace, int amount) {
    var data = furnace.getPersistentDataContainer();
    int paid = data.getOrDefault(paidOutput, PersistentDataType.INTEGER, 0);
    if (paid > 0) {
      data.set(paidOutput, PersistentDataType.INTEGER, Math.max(0, paid - amount));
      furnace.update();
    }
    return Math.max(0, amount - paid);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onFurnaceExtract(FurnaceExtractEvent event) {
    var player = event.getPlayer();
    if (!runtime.survival(player) || event.getItemAmount() <= 0) {
      return;
    }
    int count = Math.min(64, event.getItemAmount());
    if (event.getBlock().getState() instanceof Furnace furnace) {
      count = takeCredit(furnace, count);
    }
    if (count == 0) return;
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
    var data = stand.getPersistentDataContainer();
    var owner = resolveOwner(data, brewerOwnerKey);
    consume(data, brewerOwnerKey);
    stand.update();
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
      if (result != null && !result.getType().isAir() && !CustomItems.isCustom(result)) {
        event
            .getBlock()
            .getWorld()
            .dropItemNaturally(event.getBlock().getLocation().add(0.5, 1.0, 0.5), result.clone());
        return;
      }
    }
  }

  private record Contribution(UUID player, int retained, int count) {}

  private static void setOwner(
      PersistentDataContainer pdc, NamespacedKey key, Contribution change) {
    if (change.count() == 0) {
      pdc.remove(key);
      return;
    }
    var owners = pdc.getOrDefault(key, PersistentDataType.STRING, "-").split(",", -1);
    var next = new java.util.StringJoiner(",");
    for (int i = 0; i < change.retained(); i++) {
      next.add(i < owners.length ? owners[i] : "-");
    }
    for (int i = change.retained(); i < change.count(); i++) next.add(change.player().toString());
    pdc.set(key, PersistentDataType.STRING, next.toString());
  }

  private static void consume(PersistentDataContainer pdc, NamespacedKey key) {
    var owners = pdc.getOrDefault(key, PersistentDataType.STRING, "");
    int split = owners.indexOf(',');
    if (split < 0) {
      pdc.remove(key);
    } else {
      pdc.set(key, PersistentDataType.STRING, owners.substring(split + 1));
    }
  }

  private @Nullable Player resolveOwner(PersistentDataContainer pdc, NamespacedKey key) {
    var raw = pdc.get(key, PersistentDataType.STRING);
    if (raw == null) {
      return null;
    }
    var first = raw.split(",", 2)[0];
    if (first.equals("-")) return null;
    try {
      return runtime.context().plugin().getServer().getPlayer(UUID.fromString(first));
    } catch (IllegalArgumentException invalid) {
      runtime.context().logger().warn("Invalid machine owner for {}", key, invalid);
    }
    return null;
  }
}
