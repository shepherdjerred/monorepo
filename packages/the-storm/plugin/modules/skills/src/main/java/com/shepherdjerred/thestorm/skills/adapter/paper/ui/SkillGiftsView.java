package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.skills.adapter.integrations.EconomyBridge;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.MilestoneClaimStore;
import com.shepherdjerred.thestorm.skills.domain.MilestoneCatalog;
import com.shepherdjerred.thestorm.skills.domain.MilestoneClaim;
import com.shepherdjerred.thestorm.skills.domain.TreasureTable;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/** Renders and handles claiming for the 54-slot Milestone Gifts Chest GUI. */
final class SkillGiftsView {

  static final int SIZE = 54;
  static final int BACK_SLOT = 0;
  private static final int SUMMARY_SLOT = 4;
  private static final int GIFT_START = 9;

  private final SkillRuntime runtime;
  private final SkillFx fx;

  SkillGiftsView(SkillRuntime runtime, SkillFx fx) {
    this.runtime = runtime;
    this.fx = fx;
  }

  void open(Player player) {
    var storeOpt = runtime.context().services().find(MilestoneClaimStore.class);
    if (storeOpt.isEmpty()) {
      render(player, List.of());
      return;
    }
    var _ =
        storeOpt
            .orElseThrow()
            .list(player.getUniqueId())
            .whenCompleteAsync(
                (claims, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error("Could not load milestone gifts."));
                    return;
                  }
                  var unclaimed = claims.stream().filter(c -> !c.isClaimed()).toList();
                  render(player, unclaimed);
                },
                runtime.context().scheduler().mainThread());
  }

  void handleClick(
      Player player, SkillMenuHolder.Gifts holder, int rawSlot, Runnable openOverview) {
    if (rawSlot == BACK_SLOT) {
      fx.onMenuClick(player);
      openOverview.run();
      return;
    }
    var key = holder.giftSlots().get(rawSlot);
    if (key == null) {
      return;
    }
    claimGift(player, key);
  }

  private void render(Player player, List<MilestoneClaim> unclaimed) {
    var giftSlots = new LinkedHashMap<Integer, String>();
    int slot = GIFT_START;
    for (var claim : unclaimed) {
      if (slot >= SIZE) {
        break;
      }
      if (MilestoneCatalog.byKey(claim.milestoneKey()).isPresent()) {
        giftSlots.put(slot++, claim.milestoneKey());
      }
    }
    var holder = new SkillMenuHolder.Gifts(giftSlots);
    var inv =
        runtime
            .context()
            .plugin()
            .getServer()
            .createInventory(
                holder, SIZE, Component.text("Skills • Milestone Gifts", NamedTextColor.GOLD));
    holder.bind(inv);

    inv.setItem(BACK_SLOT, MenuItems.backButton());
    inv.setItem(
        SUMMARY_SLOT,
        MenuItems.of(
            Material.ENDER_CHEST,
            Component.text("Unclaimed Gifts: " + giftSlots.size(), NamedTextColor.GOLD),
            List.of(
                MenuItems.line("Click a gift chest to claim its rewards", NamedTextColor.GRAY))));

    if (giftSlots.isEmpty()) {
      inv.setItem(
          22,
          MenuItems.of(
              Material.CHEST,
              Component.text("No unclaimed gifts", NamedTextColor.GRAY),
              List.of(
                  MenuItems.line(
                      "Reach skill tier or power milestones to earn gift chests!",
                      NamedTextColor.DARK_GRAY))));
    } else {
      for (var entry : giftSlots.entrySet()) {
        MilestoneCatalog.byKey(entry.getValue())
            .ifPresent(reward -> inv.setItem(entry.getKey(), giftItem(reward)));
      }
    }
    player.openInventory(inv);
  }

  private ItemStack giftItem(MilestoneCatalog.MilestoneReward reward) {
    var lore = new ArrayList<Component>();
    lore.add(MenuItems.line("Tier: " + reward.tier().name(), NamedTextColor.YELLOW));
    if (reward.crystals() > 0) {
      lore.add(
          MenuItems.line("Crystals: " + formatCrystals(reward.crystals()), NamedTextColor.AQUA));
    }
    for (var item : reward.items()) {
      lore.add(MenuItems.line("• " + item.amount() + "x " + item.itemKey(), NamedTextColor.GREEN));
    }
    lore.add(MenuItems.line("Click to claim!", NamedTextColor.GOLD));
    var material =
        reward.tier() == MilestoneCatalog.CelebrationTier.GRANDMASTER
            ? Material.ENDER_CHEST
            : Material.CHEST;
    return MenuItems.of(material, Component.text(reward.title(), NamedTextColor.GOLD), lore, true);
  }

  private void claimGift(Player player, String key) {
    var rewardOpt = MilestoneCatalog.byKey(key);
    var storeOpt = runtime.context().services().find(MilestoneClaimStore.class);
    if (rewardOpt.isEmpty() || storeOpt.isEmpty()) {
      return;
    }
    var reward = rewardOpt.orElseThrow();
    int requiredSlots = reward.items().size();
    int emptySlots = countEmptyStorageSlots(player);
    if (emptySlots < requiredSlots) {
      player.sendMessage(
          SkillSay.error(
              "You need at least "
                  + requiredSlots
                  + " empty inventory slots to claim "
                  + reward.title()
                  + "."));
      return;
    }
    var items = materializeReward(reward);
    var _ =
        storeOpt
            .orElseThrow()
            .markClaimed(player.getUniqueId(), key)
            .whenCompleteAsync(
                (claimed, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error("Could not claim milestone gift."));
                    return;
                  }
                  if (!Boolean.TRUE.equals(claimed)) {
                    player.sendMessage(SkillSay.error("This milestone gift was already claimed."));
                    open(player);
                    return;
                  }
                  deliverReward(player, reward, items);
                  open(player);
                },
                runtime.context().scheduler().mainThread());
  }

  private List<ItemStack> materializeReward(MilestoneCatalog.MilestoneReward reward) {
    var rng = runtime.context().random();
    var materializer = runtime.treasureMaterializer();
    var items = new ArrayList<ItemStack>();
    for (var item : reward.items()) {
      var kind =
          item.stormShard()
              ? TreasureTable.DropKind.STORM_SHARD
              : (item.spellbook()
                  ? TreasureTable.DropKind.SPELLBOOK
                  : item.spellScroll()
                      ? TreasureTable.DropKind.SPELL_SCROLL
                      : TreasureTable.DropKind.MATERIAL);
      items.add(
          materializer.materialize(
              new TreasureTable.TreasureDrop(item.itemKey(), item.amount(), kind), rng));
    }
    return items;
  }

  private void deliverReward(
      Player player, MilestoneCatalog.MilestoneReward reward, List<ItemStack> items) {
    for (var stack : items) {
      var overflow = player.getInventory().addItem(stack);
      var dropLoc = player.getLocation();
      if (dropLoc != null) {
        for (var extra : overflow.values()) {
          player.getWorld().dropItemNaturally(dropLoc, extra);
        }
      }
    }
    if (reward.crystals() > 0) {
      runtime
          .context()
          .services()
          .find(EconomyBridge.class)
          .ifPresent(economy -> {
            var _ =
                economy.awardMilestoneCrystals(
                    player.getUniqueId(), reward.key(), reward.crystals());
          });
    }
    fx.onGiftClaimed(player);
    player.sendMessage(
        SkillSay.success(
            "Claimed " + reward.title() + " gift (" + formatCrystals(reward.crystals()) + ")!"));
  }

  private String formatCrystals(long amount) {
    return runtime
        .context()
        .services()
        .find(EconomyBridge.class)
        .map(economy -> economy.format(amount))
        .orElseGet(() -> amount + " crystals");
  }

  static int countEmptyStorageSlots(Player player) {
    var contents = player.getInventory().getStorageContents();
    if (contents == null) {
      return 0;
    }
    int empty = 0;
    for (var stack : contents) {
      if (stack == null || stack.getType().isAir()) {
        empty++;
      }
    }
    return empty;
  }
}
