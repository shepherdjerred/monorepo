package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Stream;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/**
 * Hands rewards to an online player on the main thread. Crystals use a transfer keyed by the claim,
 * so a repeated delivery never pays twice; items that do not fit drop at the player's feet.
 */
final class RewardGiver {

  /** The optional modules rewards are paid through. */
  record Ports(
      Optional<Wallets> wallets, Optional<SpellScrolls> scrolls, Optional<StormShards> shards) {}

  private final Ports ports;

  RewardGiver(Ports ports) {
    this.ports = ports;
  }

  /** Fails at enable when content names an unknown item or a reward whose module is off. */
  void validate(SeasonalConfig config) {
    for (var event : config.events()) {
      for (var activity : event.activities()) {
        rewardsOf(activity).forEach(reward -> validate(event.id(), reward));
      }
    }
  }

  private static Stream<Reward> rewardsOf(Activity activity) {
    return switch (activity) {
      case Activity.Doors doors -> doors.outcomes().stream().map(outcome -> outcome.reward());
      case Activity.Hunt hunt -> hunt.tiers().stream().flatMap(tier -> tier.rewards().stream());
      case Activity.Goal goal -> goal.tiers().stream().flatMap(tier -> tier.rewards().stream());
      case Activity.Contest contest ->
          contest.prizes().stream().flatMap(prize -> prize.rewards().stream());
      case Activity.Drops drops ->
          drops.table().stream().map(drop -> new Reward.Item(drop.material(), drop.amount()));
    };
  }

  void validate(String event, Reward reward) {
    switch (reward) {
      case Reward.Item(var material, var _) -> PaperNames.item(material);
      case Reward.Crystals _ -> {
        if (ports.wallets().isEmpty()) {
          throw new IllegalStateException(event + " pays crystals but the economy module is off");
        }
      }
      case Reward.SpellScroll(var spell, var _) -> {
        var scrolls =
            ports
                .scrolls()
                .orElseThrow(() ->
                    new IllegalStateException(
                        event + " gives scrolls but the spells module is off"));
        if (!scrolls.spellIds().contains(spell)) {
          throw new IllegalStateException(event + " names an unknown spell: " + spell);
        }
      }
      case Reward.SpellBook(var spell) -> {
        var spells =
            ports
                .scrolls()
                .orElseThrow(() ->
                    new IllegalStateException(
                        event + " gives spellbooks but the spells module is off"));
        if (!spells.discoverableSpellIds().contains(spell)) {
          throw new IllegalStateException(event + " names a non-discoverable spell: " + spell);
        }
      }
      case Reward.Shards _ -> {
        if (ports.shards().isEmpty()) {
          throw new IllegalStateException(event + " gives shards but the shards module is off");
        }
      }
    }
  }

  /** Materializes every physical reward before any payments or inventory changes. Main thread. */
  List<ItemStack> prepare(SeasonalStore.Claim claim) {
    var items = new ArrayList<ItemStack>();
    for (var reward : claim.rewards()) {
      switch (reward) {
        case Reward.Item(var material, var amount) ->
            items.add(new ItemStack(PaperNames.item(material), amount));
        case Reward.SpellScroll(var spell, var amount) ->
            items.add(ports.scrolls().orElseThrow().scroll(spell, amount).orElseThrow());
        case Reward.SpellBook(var spell) ->
            items.add(ports.scrolls().orElseThrow().book(spell, 1).orElseThrow());
        case Reward.Shards(var amount) -> items.add(ports.shards().orElseThrow().create(amount));
        case Reward.Crystals _ -> {}
      }
    }
    return List.copyOf(items);
  }

  /** Gives the prepared items after all keyed crystal transfers have completed. Main thread. */
  void give(Player player, List<ItemStack> items) {
    items.forEach(item -> hand(player, item));
  }

  /** Pays all retry-safe rewards before any inventory side effects occur. */
  CompletableFuture<Optional<EconomyError>> payCrystals(UUID player, SeasonalStore.Claim claim) {
    var paid = CompletableFuture.completedFuture(Optional.<EconomyError>empty());
    var rewards = claim.rewards();
    for (var index = 0; index < rewards.size(); index++) {
      if (rewards.get(index) instanceof Reward.Crystals(var amount)) {
        var rewardIndex = index;
        paid =
            paid.thenCompose(error ->
                error.isPresent()
                    ? CompletableFuture.completedFuture(error)
                    : pay(player, claim, rewardIndex, amount));
      }
    }
    return paid;
  }

  private CompletableFuture<Optional<EconomyError>> pay(
      UUID player, SeasonalStore.Claim claim, int index, long amount) {
    var key =
        UUID.nameUUIDFromBytes(
            ("seasonal:"
                    + claim.eventId()
                    + ":"
                    + claim.year()
                    + ":"
                    + player
                    + ":"
                    + claim.rewardKey()
                    + ":"
                    + index)
                .getBytes(StandardCharsets.UTF_8));
    return ports
        .wallets()
        .orElseThrow()
        .transferOnce(
            new KeyedTransfer(
                key,
                new AccountId.Server(),
                new AccountId.Player(player),
                Money.crystals(amount),
                "seasonal " + claim.eventId() + " " + claim.rewardKey()))
        .thenApply(result ->
            switch (result) {
              case Result.Ok<Receipt, EconomyError> _ -> Optional.<EconomyError>empty();
              case Result.Err<Receipt, EconomyError>(var error) -> Optional.of(error);
            });
  }

  private static void hand(Player player, ItemStack stack) {
    for (var overflow : player.getInventory().addItem(stack).values()) {
      player.getWorld().dropItemNaturally(player.getEyeLocation(), overflow);
    }
  }

  /** Bukkit lookups for content names, failing loudly on a name the server does not know. */
  static final class PaperNames {
    private PaperNames() {}

    static Material item(String name) {
      var material = Material.getMaterial(name);
      if (material == null || !material.isItem() || material == Material.AIR) {
        throw new IllegalArgumentException("invalid seasonal item: " + name);
      }
      return material;
    }
  }
}
