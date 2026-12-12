package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.economy.app.CrystalRebalance;
import com.shepherdjerred.thestorm.skills.adapter.integrations.EconomyBridge;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.MilestoneClaimStore;
import com.shepherdjerred.thestorm.skills.domain.MilestoneCatalog;
import com.shepherdjerred.thestorm.skills.domain.TreasureTable;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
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
    var cutover =
        runtime
            .context()
            .services()
            .find(CrystalRebalance.class)
            .map(CrystalRebalance::appliedAt)
            .orElseGet(() -> CompletableFuture.completedFuture(Optional.empty()));
    var _ =
        storeOpt
            .orElseThrow()
            .list(player.getUniqueId())
            .thenCombine(
                cutover,
                (claims, appliedAt) ->
                    claims.stream()
                        .filter(claim -> !claim.isClaimed())
                        .flatMap(claim -> MilestoneCatalog.forClaim(claim, appliedAt).stream())
                        .toList())
            .whenCompleteAsync(
                (unclaimed, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error("Could not load milestone gifts."));
                    return;
                  }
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
    var reward = holder.giftSlots().get(rawSlot);
    if (reward == null) {
      return;
    }
    claimGift(player, reward);
  }

  private void render(Player player, List<MilestoneCatalog.MilestoneReward> unclaimed) {
    var giftSlots = new LinkedHashMap<Integer, MilestoneCatalog.MilestoneReward>();
    int slot = GIFT_START;
    for (var reward : unclaimed) {
      if (slot >= SIZE) {
        break;
      }
      giftSlots.put(slot++, reward);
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
      giftSlots.forEach((position, reward) -> inv.setItem(position, giftItem(reward)));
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

  private void claimGift(Player player, MilestoneCatalog.MilestoneReward reward) {
    var storeOpt = runtime.context().services().find(MilestoneClaimStore.class);
    if (storeOpt.isEmpty()) {
      return;
    }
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
    var store = storeOpt.orElseThrow();
    var claim =
        reward.crystals() == 0
            ? store.markClaimed(player.getUniqueId(), reward.key())
            : payAndClaim(player, reward, store);
    var _ =
        claim.whenCompleteAsync(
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
              deliverReward(player, reward);
              open(player);
            },
            runtime.context().scheduler().mainThread());
  }

  private CompletableFuture<Boolean> payAndClaim(
      Player player, MilestoneCatalog.MilestoneReward reward, MilestoneClaimStore store) {
    var playerId = player.getUniqueId();
    return runtime
        .context()
        .services()
        .find(EconomyBridge.class)
        .map(economy -> economy.awardMilestoneCrystals(playerId, reward.key(), reward.crystals()))
        .orElseGet(() -> CompletableFuture.completedFuture(false))
        .thenComposeAsync(
            paid -> {
              if (!paid) throw new IllegalStateException("Milestone crystal transfer failed");
              if (!player.isOnline()) return CompletableFuture.completedFuture(false);
              return store.markClaimed(playerId, reward.key());
            },
            runtime.context().scheduler().mainThread());
  }

  private void deliverReward(Player player, MilestoneCatalog.MilestoneReward reward) {
    var rng = runtime.context().random();
    var materializer = runtime.treasureMaterializer();
    for (var item : reward.items()) {
      var kind =
          item.stormShard()
              ? TreasureTable.DropKind.STORM_SHARD
              : (item.spellbook()
                  ? TreasureTable.DropKind.SPELLBOOK
                  : item.spellScroll()
                      ? TreasureTable.DropKind.SPELL_SCROLL
                      : TreasureTable.DropKind.MATERIAL);
      var stack =
          materializer.materialize(
              new TreasureTable.TreasureDrop(item.itemKey(), item.amount(), kind), rng);
      var overflow = player.getInventory().addItem(stack);
      var dropLoc = player.getLocation();
      if (dropLoc != null) {
        for (var extra : overflow.values()) {
          player.getWorld().dropItemNaturally(dropLoc, extra);
        }
      }
    }
    fx.onGiftClaimed(player);
    var cash = reward.crystals() == 0 ? "" : " (" + formatCrystals(reward.crystals()) + ")";
    player.sendMessage(SkillSay.success("Claimed " + reward.title() + " gift" + cash + "!"));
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
