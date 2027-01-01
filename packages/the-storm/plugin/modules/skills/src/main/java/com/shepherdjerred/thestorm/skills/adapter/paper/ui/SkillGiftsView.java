package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.economy.app.CrystalRebalance;
import com.shepherdjerred.thestorm.skills.adapter.integrations.EconomyBridge;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.MilestoneClaimStore;
import com.shepherdjerred.thestorm.skills.domain.MilestoneCatalog;
import com.shepherdjerred.thestorm.skills.domain.MilestoneClaim;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import com.shepherdjerred.thestorm.skills.domain.TreasureTable;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** Renders and handles claiming for the 54-slot Milestone Gifts Chest GUI. */
final class SkillGiftsView {

  static final int SIZE = 54;
  static final int BACK_SLOT = 0;
  private static final int SUMMARY_SLOT = 4;
  private static final int GIFT_START = 9;

  private final SkillRuntime runtime;
  private final SkillFx fx;
  private final SkillGiftReceipts receipts;
  private final Set<UUID> claiming = new HashSet<>();

  SkillGiftsView(SkillRuntime runtime, SkillFx fx) {
    this.runtime = runtime;
    this.fx = fx;
    this.receipts = new SkillGiftReceipts(runtime.context());
  }

  private record MenuData(List<MilestoneClaim> claims, Optional<Instant> cutover) {}

  Predicate<MilestoneClaim> unclaimed(Player player) {
    return receipts.unclaimed(player);
  }

  void joined(Player player) {
    runtime
        .context()
        .services()
        .find(MilestoneClaimStore.class)
        .ifPresent(store -> receipts.joined(player, store));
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
            .thenCombine(cutover, MenuData::new)
            .whenCompleteAsync(
                (loaded, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error(SkillsCopy.menuGiftsLoadFailed()));
                    return;
                  }
                  render(
                      player,
                      loaded.claims().stream()
                          .filter(unclaimed(player))
                          .flatMap(
                              claim -> MilestoneCatalog.forClaim(claim, loaded.cutover()).stream())
                          .toList());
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
                holder,
                SIZE,
                Component.text(SkillsCopy.menuGiftsTitleScreen(), NamedTextColor.GOLD));
    holder.bind(inv);

    inv.setItem(BACK_SLOT, MenuItems.backButton());
    inv.setItem(
        SUMMARY_SLOT,
        MenuItems.of(
            Material.ENDER_CHEST,
            Component.text(
                SkillsCopy.menuGiftsUnclaimedTitle(giftSlots.size()), NamedTextColor.GOLD),
            List.of(MenuItems.line(SkillsCopy.menuGiftsUnclaimedLore(), NamedTextColor.GRAY))));

    if (giftSlots.isEmpty()) {
      inv.setItem(
          22,
          MenuItems.of(
              Material.CHEST,
              Component.text(SkillsCopy.menuGiftsNoneTitle(), NamedTextColor.GRAY),
              List.of(MenuItems.line(SkillsCopy.menuGiftsNoneLore(), NamedTextColor.DARK_GRAY))));
    } else {
      giftSlots.forEach((position, reward) -> inv.setItem(position, giftItem(reward)));
    }
    player.openInventory(inv);
  }

  private ItemStack giftItem(MilestoneCatalog.MilestoneReward reward) {
    var lore = new ArrayList<Component>();
    lore.add(
        MenuItems.line(SkillsCopy.menuGiftsItemTier(reward.tier().name()), NamedTextColor.YELLOW));
    if (reward.crystals() > 0) {
      lore.add(
          MenuItems.line(
              SkillsCopy.menuGiftsItemCrystals(formatCrystals(reward.crystals())),
              NamedTextColor.AQUA));
    }
    for (var item : reward.items()) {
      lore.add(
          MenuItems.line(
              SkillsCopy.menuGiftsItemLine(item.amount(), item.itemKey()), NamedTextColor.GREEN));
    }
    lore.add(MenuItems.line(SkillsCopy.menuGiftsItemClick(), NamedTextColor.GOLD));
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
    if (!reward.items().isEmpty() && !receipts.available()) {
      player.sendMessage(SkillSay.error(SkillsCopy.menuGiftsDeliverFailed()));
      return;
    }
    if (!reward.items().isEmpty() && !canReceiveItems(player)) {
      player.sendMessage(SkillSay.error(SkillsCopy.menuGiftsSurvivalOnly()));
      return;
    }
    var requiredSlots = reward.items().size();
    if (countEmptyStorageSlots(player) < requiredSlots) {
      needsSpace(player, reward, requiredSlots);
      return;
    }
    var playerId = player.getUniqueId();
    if (!claiming.add(playerId)) return;
    var revision = runtime.revision(playerId);
    var store = storeOpt.orElseThrow();
    var visible = unclaimed(player);
    var _ =
        store
            .get(playerId, reward.key())
            .thenCompose(claim -> prepareClaim(claim.filter(visible), playerId, reward, store))
            .whenCompleteAsync(
                (claimed, failure) -> {
                  claiming.remove(playerId);
                  if (!connected(player) || revision != runtime.revision(playerId)) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error(SkillsCopy.menuGiftsClaimFailed()));
                    return;
                  }
                  if (claimed.isEmpty()) {
                    player.sendMessage(SkillSay.error(SkillsCopy.menuGiftsAlreadyClaimed()));
                    open(player);
                    return;
                  }
                  completeClaim(player, reward, claimed.orElseThrow());
                },
                runtime.context().scheduler().mainThread());
  }

  private CompletableFuture<Optional<MilestoneClaim>> prepareClaim(
      Optional<MilestoneClaim> claim,
      UUID playerId,
      MilestoneCatalog.MilestoneReward reward,
      MilestoneClaimStore store) {
    if (claim.isEmpty()) return CompletableFuture.completedFuture(Optional.empty());
    var payment =
        reward.crystals() == 0
            ? CompletableFuture.completedFuture(true)
            : runtime
                .context()
                .services()
                .find(EconomyBridge.class)
                .map(economy ->
                    economy.awardMilestoneCrystals(playerId, reward.key(), reward.crystals()))
                .orElseGet(() -> CompletableFuture.completedFuture(false));
    return payment.thenCompose(paid -> {
      if (!paid) throw new IllegalStateException("Milestone crystal transfer failed");
      if (reward.items().isEmpty()) {
        return store
            .markClaimed(playerId, reward.key())
            .thenApply(marked -> marked ? claim : Optional.empty());
      }
      return CompletableFuture.completedFuture(claim);
    });
  }

  private void completeClaim(
      Player player, MilestoneCatalog.MilestoneReward reward, MilestoneClaim claim) {
    if (!reward.items().isEmpty()) {
      if (!canReceiveItems(player)) {
        player.sendMessage(SkillSay.error(SkillsCopy.menuGiftsSurvivalOnly()));
        return;
      }
      if (!unclaimed(player).test(claim) || !deliverItems(player, reward, claim)) return;
    }
    fx.onGiftClaimed(player);
    var cash =
        reward.crystals() == 0
            ? ""
            : SkillsCopy.menuGiftsClaimedCash(formatCrystals(reward.crystals()));
    player.sendMessage(SkillSay.success(SkillsCopy.menuGiftsClaimed(reward.title(), cash)));
    open(player);
  }

  private boolean connected(Player player) {
    var online = runtime.context().plugin().getServer().getPlayer(player.getUniqueId());
    return player.isOnline() && online != null && online.getEntityId() == player.getEntityId();
  }

  private boolean canReceiveItems(Player player) {
    return !player.isDead() && !runtime.inArena(player) && runtime.survival(player);
  }

  private static void needsSpace(
      Player player, MilestoneCatalog.MilestoneReward reward, int requiredSlots) {
    player.sendMessage(
        SkillSay.error(SkillsCopy.menuGiftsNeedSpace(requiredSlots, reward.title())));
  }

  private boolean deliverItems(
      Player player, MilestoneCatalog.MilestoneReward reward, MilestoneClaim claim) {
    var stacks = materialize(reward);
    if (countEmptyStorageSlots(player) < stacks.size()) {
      needsSpace(player, reward, stacks.size());
      return false;
    }
    var inventory = player.getInventory();
    var before = requireNonNull(inventory.getStorageContents());
    var updated = before.clone();
    var slot = 0;
    for (var stack : stacks) {
      while (!isEmpty(updated[slot])) slot++;
      updated[slot++] = stack;
    }
    try {
      inventory.setStorageContents(updated);
      receipts.record(player, claim);
    } catch (RuntimeException failure) {
      inventory.setStorageContents(before);
      runtime
          .context()
          .logger()
          .error("Could not deliver skill gift {}", claim.milestoneKey(), failure);
      player.sendMessage(SkillSay.error(SkillsCopy.menuGiftsDeliverFailed()));
      return false;
    }
    return true;
  }

  private List<ItemStack> materialize(MilestoneCatalog.MilestoneReward reward) {
    var stacks = new ArrayList<ItemStack>();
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
      var remaining = stack.getAmount();
      while (remaining > 0) {
        var size = Math.min(stack.getMaxStackSize(), remaining);
        stacks.add(stack.asQuantity(size));
        remaining -= size;
      }
    }
    return stacks;
  }

  private String formatCrystals(long amount) {
    return runtime
        .context()
        .services()
        .find(EconomyBridge.class)
        .map(economy -> economy.format(amount))
        .orElseGet(() -> SkillsCopy.menuGiftsCrystalsFallback(amount));
  }

  static int countEmptyStorageSlots(Player player) {
    var contents = player.getInventory().getStorageContents();
    if (contents == null) {
      return 0;
    }
    int empty = 0;
    for (var stack : contents) {
      if (isEmpty(stack)) {
        empty++;
      }
    }
    return empty;
  }

  private static boolean isEmpty(@Nullable ItemStack stack) {
    return stack == null || stack.getType().isAir();
  }
}
